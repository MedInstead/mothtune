//! Writing UUIDs into the configured UUID tag.
//!
//! Only ever on request: tracks without a UUID get one (a new one, or the one
//! they already carry in another tag), and duplicates get their own. The files
//! are written by the safe metadata writer, one tag per file. Other text in
//! the tag (e.g. a real album name) is left alone unless the user chose to
//! replace it; it is then saved in a list first.
use crate::config::{looks_like_uuid, EngineConfig};
use crate::{db, ffi, library, metadata, playlists};
use anyhow::{anyhow, bail};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Tags offered for UUIDs, besides the configured one.
const TAGS: &[&str] = &["UUID", "ALBUM", "MUSICBRAINZ_TRACKID", "COMMENT", "GROUPING", "DESCRIPTION"];

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Request {
    /// Files to look at; every file when absent.
    pub file_ids: Option<Vec<i64>>,
    /// The tag the user agreed to. Nothing is written if the setting has changed since.
    pub tag: String,
    /// Also replace text in the tag that is not a UUID.
    pub replace: bool,
    /// Use the UUID a file already has in this other tag, where there is one.
    pub copy_from: Option<String>,
    /// Give files that share a UUID one of their own instead.
    pub renew: bool,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Written,
    /// Nothing to do any more: the file changed since the request.
    Skipped,
}

pub fn tag_name(cfg: &EngineConfig) -> String {
    cfg.uuid_tag.trim().to_uppercase()
}

/// Whether two configurations recognise the same UUIDs.
pub fn same_rules(a: &EngineConfig, b: &EngineConfig) -> bool {
    tag_name(a) == tag_name(b) && a.uuid_strict == b.uuid_strict
}

fn first<'a>(props: &'a BTreeMap<String, Vec<String>>, tag: &str) -> Option<&'a str> {
    props.get(tag).and_then(|v| v.first()).map(|v| v.trim()).filter(|v| !v.is_empty())
}

fn all_text(props: &BTreeMap<String, Vec<String>>, tag: &str) -> Option<String> {
    props.get(tag).map(|v| v.join("; ")).filter(|v| !v.trim().is_empty())
}

struct Track {
    id: i64,
    status: i64,
    uuid: Option<String>,
    props: BTreeMap<String, Vec<String>>,
}

fn tracks(c: &Connection, only: Option<&[i64]>) -> anyhow::Result<Vec<Track>> {
    let only: Option<HashSet<i64>> = only.map(|v| v.iter().copied().collect());
    let mut st = c.prepare("SELECT id, status, uuid, tags_json FROM files ORDER BY id")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?)))?;
    let mut out = vec![];
    for r in rows {
        let (id, status, uuid, tags) = r?;
        if only.as_ref().map(|o| o.contains(&id)).unwrap_or(true) {
            out.push(Track { id, status, uuid, props: serde_json::from_str(&tags).unwrap_or_default() });
        }
    }
    Ok(out)
}

/// What each candidate tag holds across the library, to help choosing one.
pub fn tags(c: &Connection, cfg: &EngineConfig) -> anyhow::Result<Value> {
    let current = tag_name(cfg);
    let mut names: Vec<String> = TAGS.iter().map(|t| t.to_string()).collect();
    if !names.contains(&current) {
        names.insert(0, current);
    }
    let all: Vec<Track> = tracks(c, None)?.into_iter().filter(|t| t.status != library::STATUS_MISSING).collect();
    let list: Vec<Value> = names
        .iter()
        .map(|tag| {
            let (mut other, mut empty) = (0, 0);
            let mut seen: HashMap<String, i64> = HashMap::new();
            for t in &all {
                match first(&t.props, tag) {
                    Some(v) if looks_like_uuid(v) => *seen.entry(v.to_lowercase()).or_default() += 1,
                    Some(_) => other += 1,
                    None => empty += 1,
                }
            }
            json!({"tag": tag, "uuid": seen.values().sum::<i64>(), "distinct": seen.len(), "other": other, "empty": empty})
        })
        .collect();
    Ok(json!({"total": all.len(), "tags": list}))
}

/// The files among `ids` that need a UUID of their own. In every group one
/// file keeps the shared UUID, and with it the ratings, plays and playlist
/// entries: a file that was not chosen, else the one that was added first.
fn duplicates(c: &Connection, ids: Option<&[i64]>) -> anyhow::Result<Vec<i64>> {
    let chosen: Option<HashSet<i64>> = ids.map(|v| v.iter().copied().collect());
    let mut st = c.prepare(
        "SELECT id, uuid, status FROM files WHERE status<>?1 AND uuid IN
         (SELECT uuid FROM files WHERE uuid IS NOT NULL AND status<>?1 GROUP BY uuid HAVING COUNT(*)>1) ORDER BY uuid, id",
    )?;
    let rows = st.query_map([library::STATUS_MISSING], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?;
    let mut groups: BTreeMap<String, Vec<(i64, bool)>> = BTreeMap::new();
    for r in rows {
        let (id, uuid, status) = r?;
        // values that are not UUIDs (accepted without the strict setting) are text to keep
        if looks_like_uuid(&uuid) {
            let change = status == library::STATUS_OK && chosen.as_ref().map(|s| s.contains(&id)).unwrap_or(true);
            groups.entry(uuid).or_default().push((id, change));
        }
    }
    let mut out = vec![];
    for g in groups.into_values() {
        let keep = g.iter().any(|x| !x.1);
        out.extend(g.iter().filter(|x| x.1).skip(usize::from(!keep)).map(|x| x.0));
    }
    Ok(out)
}

/// What `run` would do, for the confirmation. Reads the library only.
pub fn plan(c: &Connection, cfg: &EngineConfig, req: &Request) -> anyhow::Result<Value> {
    let tag = tag_name(cfg);
    let ids = req.file_ids.as_deref();
    if req.renew {
        return Ok(json!({"tag": tag, "renew": duplicates(c, ids)?.len()}));
    }
    let (mut ready, mut occupied, mut unavailable) = (0, 0, 0);
    let mut texts: HashMap<String, i64> = HashMap::new();
    // how many have a UUID in another tag: [with an empty UUID tag, with other text in it]
    let mut elsewhere: BTreeMap<&str, [i64; 2]> = BTreeMap::new();
    for t in tracks(c, ids)?.iter().filter(|t| t.uuid.is_none()) {
        if t.status != library::STATUS_OK {
            unavailable += 1;
            continue;
        }
        let text = all_text(&t.props, &tag);
        let slot = usize::from(text.is_some());
        match text {
            Some(v) => {
                occupied += 1;
                *texts.entry(v).or_default() += 1;
            }
            None => ready += 1,
        }
        for other in TAGS.iter().filter(|o| **o != tag) {
            if first(&t.props, other).map(looks_like_uuid).unwrap_or(false) {
                elsewhere.entry(other).or_default()[slot] += 1;
            }
        }
    }
    let mut examples: Vec<(String, i64)> = texts.into_iter().collect();
    examples.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    examples.truncate(4);
    let mut elsewhere: Vec<(&str, [i64; 2])> = elsewhere.into_iter().collect();
    elsewhere.sort_by_key(|(_, n)| -(n[0] + n[1]));
    Ok(json!({
        "tag": tag, "ready": ready, "occupied": occupied, "unavailable": unavailable,
        "examples": examples.iter().map(|(t, n)| json!({"text": t, "count": n})).collect::<Vec<_>>(),
        "elsewhere": elsewhere.iter().map(|(t, n)| json!({"tag": t, "ready": n[0], "occupied": n[1]})).collect::<Vec<_>>(),
    }))
}

/// The files a request is about, in the order they are handled.
pub fn targets(c: &Connection, cfg: &EngineConfig, req: &Request) -> anyhow::Result<Vec<i64>> {
    if req.renew {
        return duplicates(c, req.file_ids.as_deref());
    }
    let tag = tag_name(cfg);
    Ok(tracks(c, req.file_ids.as_deref())?
        .into_iter()
        .filter(|t| t.uuid.is_none() && t.status == library::STATUS_OK && (req.replace || all_text(&t.props, &tag).is_none()))
        .map(|t| t.id)
        .collect())
}

/// Text that is about to be replaced, kept in a plain list so it can be
/// looked up again: nothing else remembers it.
pub struct Replaced {
    path: PathBuf,
    file: Option<std::fs::File>,
}

impl Replaced {
    pub fn new(data_dir: &Path, tag: &str) -> Self {
        let safe: String = tag.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        let name = format!("{safe}-{}.txt", chrono::Local::now().format("%Y-%m-%d_%H-%M-%S"));
        Replaced { path: data_dir.join("replaced-tags").join(name), file: None }
    }

    fn add(&mut self, tag: &str, file: &str, text: &str) -> std::io::Result<()> {
        if self.file.is_none() {
            std::fs::create_dir_all(self.path.parent().unwrap_or(Path::new(".")))?;
            let mut f = std::fs::OpenOptions::new().append(true).create(true).open(&self.path)?;
            writeln!(f, "Text that was in the tag {tag} before Mothtune replaced it with a UUID.\nFile, then the old text:\n")?;
            self.file = Some(f);
        }
        let Some(f) = self.file.as_mut() else { return Ok(()) };
        writeln!(f, "{file}\t{}", text.replace(['\n', '\r'], " "))?;
        f.sync_data()
    }

    /// The list, if anything was put in it.
    pub fn path(&self) -> Option<String> {
        self.file.as_ref().map(|_| self.path.to_string_lossy().into_owned())
    }
}

/// Handles one file. The caller holds the write lock.
pub fn give(c: &Connection, cfg: &EngineConfig, id: i64, req: &Request, replaced: &mut Replaced) -> anyhow::Result<Outcome> {
    let tag = tag_name(cfg);
    let row: Option<(String, i64, i64, Option<String>)> = c
        .query_row("SELECT path, root_id, status, uuid FROM files WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()?;
    let Some((path, root, status, known)) = row else { bail!("unknown track") };
    if status != library::STATUS_OK {
        bail!("file is not available");
    }
    let file = Path::new(&path);
    // the file itself decides, not what the library remembers of it
    let tags = ffi::read_tags(file);
    if !tags.ok {
        bail!("tags cannot be read from this file");
    }
    let current = library::uuid_from_tags(&tags, cfg);
    let text = all_text(&tags.props, &tag);
    if req.renew {
        let shared: bool = c.prepare("SELECT 1 FROM files WHERE uuid=?1 AND id<>?2 AND status<>?3")?.exists(params![current, id, library::STATUS_MISSING])?;
        if current != known || !current.as_deref().map(looks_like_uuid).unwrap_or(false) || !shared {
            refresh(c, id, root, &library::read_file(file, cfg))?;
            return Ok(Outcome::Skipped);
        }
    } else if current.is_some() || (text.is_some() && !req.replace) {
        refresh(c, id, root, &library::read_file(file, cfg))?;
        return Ok(Outcome::Skipped);
    }
    let copied = req.copy_from.as_ref().filter(|_| !req.renew).and_then(|from| first(&tags.props, &from.trim().to_uppercase())).filter(|v| looks_like_uuid(v));
    let uuid = copied.map(String::from).unwrap_or_else(db::new_uuid);
    if let Some(t) = text.filter(|_| !req.renew) {
        replaced.add(&tag, &path, &t).map_err(|e| anyhow!("the old text could not be saved, so it was not replaced: {e}"))?;
    }
    let written = metadata::write_file(file, &[(tag.clone(), vec![uuid.clone()])], &[], &mut BTreeMap::new());
    let fresh = library::read_file(file, cfg);
    let stored = fresh.uuid.as_deref() == Some(uuid.to_lowercase().as_str());
    refresh(c, id, root, &fresh)?;
    written?;
    if !stored {
        bail!("this file format cannot store the tag {tag}");
    }
    Ok(Outcome::Written)
}

/// Updates the library entry of a file whose tags were just written. When its
/// UUID changed, what is stored for the track moves along, unless another file
/// still carries the old UUID. Returns whether the UUID changed.
pub fn refresh(c: &Connection, id: i64, root: i64, row: &library::FileRow) -> anyhow::Result<bool> {
    let tx = c.unchecked_transaction()?;
    let ident = || tx.query_row("SELECT identity FROM files WHERE id=?1", [id], |r| r.get::<_, String>(0));
    let old = ident()?;
    library::update_row(&tx, id, root, row)?;
    let new = ident()?;
    if old != new {
        if !tx.prepare("SELECT 1 FROM files WHERE identity=?1")?.exists([&old])? {
            playlists::follow(&tx, &HashMap::from([(old.clone(), new.clone())]))?;
        }
        library::migrate_ratings(&tx)?;
    }
    tx.commit()?;
    Ok(old != new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ctx::Ctx;
    use std::sync::Arc;

    struct Lib {
        dir: PathBuf,
        ctx: Arc<Ctx>,
        c: Connection,
    }

    impl Lib {
        fn new(name: &str) -> Lib {
            let dir = std::env::temp_dir().join(format!("mothtune-uuids-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("music")).unwrap();
            let ctx = Ctx::new(dir.join("data").join("library.db"), Arc::new(|_, _| {})).unwrap();
            let c = ctx.conn().unwrap();
            Lib { dir, ctx, c }
        }

        fn cfg(&self) -> EngineConfig {
            self.ctx.cfg.read().clone()
        }

        fn use_tag(&self, tag: &str) {
            self.ctx.cfg.write().uuid_tag = tag.into();
            library::Library::new(self.ctx.clone()).reidentify().unwrap();
        }

        fn add(&self, fixture: &str, name: &str, tags: &[(&str, &str)]) -> i64 {
            let path = self.dir.join("music").join(name);
            std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(fixture), &path).unwrap();
            // the fixtures have an album of their own
            let mut set = vec![("ALBUM".to_string(), vec![])];
            for (k, v) in tags {
                set.retain(|s| s.0 != *k);
                set.push((k.to_string(), vec![v.to_string()]));
            }
            metadata::write_file(&path, &set, &[], &mut BTreeMap::new()).unwrap();
            library::insert_row(&self.c, 1, &library::read_file(&path, &self.cfg())).unwrap()
        }

        fn tag(&self, id: i64, tag: &str) -> Option<String> {
            let p: String = self.c.query_row("SELECT path FROM files WHERE id=?1", [id], |r| r.get(0)).unwrap();
            ffi::read_tags(Path::new(&p)).first(tag).map(String::from)
        }

        fn uuid(&self, id: i64) -> Option<String> {
            self.c.query_row("SELECT uuid FROM files WHERE id=?1", [id], |r| r.get(0)).unwrap()
        }

        fn run(&self, req: Request) -> (Vec<Result<Outcome, String>>, Option<String>) {
            let cfg = self.cfg();
            let mut replaced = Replaced::new(&self.dir.join("data"), &tag_name(&cfg));
            let ids = targets(&self.c, &cfg, &req).unwrap();
            let r = ids.iter().map(|id| give(&self.c, &cfg, *id, &req, &mut replaced).map_err(|e| e.to_string())).collect();
            (r, replaced.path())
        }

        fn personal(&self, id: i64) -> (i64, i64, i64) {
            db::rebuild_counts(&self.c).unwrap();
            self.c
                .query_row(
                    "SELECT COALESCE((SELECT rating FROM ratings r WHERE r.identity=f.identity),0), COALESCE((SELECT total FROM counts c WHERE c.identity=f.identity),0),
                     (SELECT COUNT(*) FROM playlist_items p WHERE p.identity=f.identity) FROM files f WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap()
        }

        /// Rated 4, played once, in one playlist.
        fn like(&self, id: i64) {
            self.c
                .execute_batch(&format!(
                    "INSERT INTO ratings(identity,rating) SELECT identity,4 FROM files WHERE id={id};
                     INSERT INTO plays(file_id,uuid,ts,day,month) SELECT id,uuid,100,'2026-01-01','2026-01' FROM files WHERE id={id};
                     INSERT INTO playlist_items(playlist_id,pos,identity) SELECT 1,0,identity FROM files WHERE id={id};"
                ))
                .unwrap();
        }
    }

    impl Drop for Lib {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    const A: &str = "3f2a1b4c-1111-4222-8333-444455556666";

    /// Every supported format stores a UUID in every offered tag, and the
    /// sound stays the same (`write_file` refuses anything else).
    #[test]
    fn every_format_and_tag() {
        let formats = ["t.aiff", "t.flac", "t.mp3", "t.ogg", "t.opus", "t.wav", "t.wma", "t.wv", "t_aac.m4a", "t_alac.m4a"];
        let mut refused = vec![];
        for tag in TAGS {
            let l = Lib::new(&format!("formats-{tag}"));
            l.ctx.cfg.write().uuid_tag = tag.to_string();
            for f in formats {
                let id = l.add(f, f, &[(tag, "")]);
                let r = l.run(Request { file_ids: Some(vec![id]), ..Default::default() }).0;
                if r[0].is_err() {
                    refused.push((f, *tag));
                    assert_eq!(l.uuid(id), None);
                    continue;
                }
                assert_eq!(r, [Ok(Outcome::Written)], "{f} {tag}");
                assert!(looks_like_uuid(&l.uuid(id).unwrap()), "{f} {tag}");
                assert_eq!(l.tag(id, tag), l.uuid(id), "{f} {tag}");
            }
        }
        // WMA only has a fixed set of tags; the user gets an error for these
        assert_eq!(refused, [("t.wma", "UUID"), ("t.wma", "GROUPING"), ("t.wma", "DESCRIPTION")]);
    }

    #[test]
    fn personal_data_moves_to_the_new_uuid() {
        let l = Lib::new("personal");
        let (a, b) = (l.add("t.flac", "a.flac", &[]), l.add("t.mp3", "b.mp3", &[("ALBUM", A)]));
        l.like(a);
        assert_eq!(l.personal(a), (4, 1, 1));
        assert_eq!(plan(&l.c, &l.cfg(), &Request::default()).unwrap()["ready"], 1);
        assert_eq!(l.run(Request::default()).0, [Ok(Outcome::Written)]);
        assert_eq!(l.personal(a), (4, 1, 1));
        assert!(l.uuid(a).is_some() && l.uuid(a) != l.uuid(b));
        assert_eq!(l.uuid(b).as_deref(), Some(A), "existing UUIDs are never touched");
        assert!(l.run(Request::default()).0.is_empty(), "nothing left to do");
    }

    #[test]
    fn other_text_is_kept_unless_replacing_was_chosen() {
        let l = Lib::new("text");
        let id = l.add("t.flac", "a.flac", &[("ALBUM", "Real Album")]);
        let p = plan(&l.c, &l.cfg(), &Request::default()).unwrap();
        assert_eq!((&p["ready"], &p["occupied"], &p["examples"][0]["text"]), (&json!(0), &json!(1), &json!("Real Album")));
        assert!(l.run(Request::default()).0.is_empty());
        // the library does not know yet that the file has an album
        l.c.execute("UPDATE files SET tags_json='{}'", []).unwrap();
        assert_eq!(l.run(Request::default()), (vec![Ok(Outcome::Skipped)], None));
        assert_eq!(l.tag(id, "ALBUM").as_deref(), Some("Real Album"));
        let (r, list) = l.run(Request { replace: true, ..Default::default() });
        assert_eq!(r, [Ok(Outcome::Written)]);
        assert!(looks_like_uuid(&l.tag(id, "ALBUM").unwrap()));
        let list = std::fs::read_to_string(list.unwrap()).unwrap();
        assert!(list.contains("a.flac\tReal Album\n"), "{list}");
    }

    /// Moving to another tag: the tracks stay the ones they were.
    #[test]
    fn uuids_can_be_copied_from_another_tag() {
        let l = Lib::new("copy");
        let (a, b) = (l.add("t.flac", "a.flac", &[("ALBUM", A)]), l.add("t.ogg", "b.ogg", &[]));
        l.like(a);
        l.use_tag("UUID");
        assert_eq!(l.uuid(a), None);
        assert_eq!(plan(&l.c, &l.cfg(), &Request::default()).unwrap()["elsewhere"], json!([{"tag": "ALBUM", "ready": 1, "occupied": 0}]));
        let r = l.run(Request { copy_from: Some("ALBUM".into()), ..Default::default() }).0;
        assert_eq!(r, [Ok(Outcome::Written), Ok(Outcome::Written)]);
        assert_eq!(l.uuid(a).as_deref(), Some(A));
        assert_eq!(l.tag(a, "ALBUM").as_deref(), Some(A), "the old tag stays");
        assert_eq!(l.personal(a), (4, 1, 1));
        assert!(l.uuid(b).is_some());
        let t = tags(&l.c, &l.cfg()).unwrap();
        assert_eq!(t["tags"][0], json!({"tag": "UUID", "uuid": 2, "distinct": 2, "other": 0, "empty": 0}));
        assert_eq!(t["tags"][1], json!({"tag": "ALBUM", "uuid": 1, "distinct": 1, "other": 0, "empty": 1}));
    }

    #[test]
    fn duplicates_get_their_own_and_one_keeps_the_data() {
        let l = Lib::new("dup");
        let ids: Vec<i64> = ["a.flac", "b.flac", "c.flac"].iter().map(|n| l.add("t.flac", n, &[("ALBUM", A)])).collect();
        l.like(ids[0]);
        let req = |file_ids| Request { file_ids, renew: true, ..Default::default() };
        // chosen by hand: the others keep the UUID
        assert_eq!(targets(&l.c, &l.cfg(), &req(Some(vec![ids[0]]))).unwrap(), [ids[0]]);
        // a missing file is no reason to change the one that is there
        l.c.execute("UPDATE files SET status=1 WHERE id IN (?1,?2)", [ids[1], ids[2]]).unwrap();
        assert!(targets(&l.c, &l.cfg(), &req(None)).unwrap().is_empty());
        l.c.execute("UPDATE files SET status=0", []).unwrap();
        assert_eq!(plan(&l.c, &l.cfg(), &req(None)).unwrap()["renew"], 2);
        assert_eq!(l.run(req(None)).0, [Ok(Outcome::Written), Ok(Outcome::Written)]);
        assert_eq!(l.uuid(ids[0]).as_deref(), Some(A));
        assert_eq!(l.personal(ids[0]), (4, 1, 1));
        assert_eq!(l.personal(ids[1]), (0, 0, 0));
        assert!(l.uuid(ids[1]) != l.uuid(ids[2]) && l.uuid(ids[1]).as_deref() != Some(A));
        assert!(l.run(req(None)).0.is_empty());
    }

    /// Without the strict setting an album name counts as an identity; it must
    /// not be taken for a duplicated UUID and overwritten.
    #[test]
    fn shared_album_names_are_not_duplicates() {
        let l = Lib::new("loose");
        l.ctx.cfg.write().uuid_strict = false;
        for n in ["a.flac", "b.flac"] {
            l.add("t.flac", n, &[("ALBUM", "Real Album")]);
        }
        assert!(l.run(Request { renew: true, ..Default::default() }).0.is_empty());
        assert!(l.run(Request { replace: true, ..Default::default() }).0.is_empty());
    }

    #[test]
    fn a_file_that_cannot_be_written_is_reported() {
        let l = Lib::new("fail");
        let id = l.add("t.flac", "a.flac", &[]);
        std::fs::write(l.dir.join("music/a.flac"), b"not music").unwrap();
        assert!(l.run(Request::default()).0[0].is_err());
        assert_eq!(std::fs::read(l.dir.join("music/a.flac")).unwrap(), b"not music");
        assert_eq!(l.uuid(id), None);
    }
}
