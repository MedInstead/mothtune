//! Mothtune engine. On the desktop a background process speaking JSON lines over
//! stdin/stdout, on Android a library inside the app (see `android`).
//!
//! Request:  {"id": 1, "method": "library.query", "params": {...}}
//! Response: {"id": 1, "result": ...} or {"id": 1, "error": "..."}
//! Event:    {"event": "player.state", "data": {...}}
mod artwork;
mod backup;
mod config;
mod ctx;
mod db;
mod drive;
mod dsp;
mod ffi;
mod library;
mod lyrics;
mod metadata;
mod output;
mod paths;
mod player;
mod playlists;
mod query;
mod queue;
mod stats;
mod storage;
#[cfg(target_os = "android")]
mod android;
mod sync;
mod uuids;

use anyhow::{anyhow, Context};
use ctx::Ctx;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::BufRead;
use std::path::Path;
use std::sync::Arc;

struct App {
    ctx: Arc<Ctx>,
    lib: Arc<library::Library>,
    player: Arc<player::Player>,
    imports: Mutex<HashMap<u64, stats::ImportPreview>>,
    write_lock: Mutex<()>,
    sync_lock: Mutex<()>,
    sync_state: Mutex<SyncState>,
    /// Background jobs the user asked to stop (lyrics, UUIDs).
    cancelled: Mutex<std::collections::HashSet<u64>>,
}

/// What the sync page shows besides stored settings.
#[derive(Default)]
struct SyncState {
    running: bool,
    error: Option<String>,
    /// Number of the sign-in under way; starting or cancelling one ends the others.
    sign_in: Option<u64>,
}

/// How often Mothtune syncs by itself while it runs.
const SYNC_EVERY: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Set where the environment does not tell (Android).
static DEVICE_NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// This computer's name, used as the default "source" of play-count exports.
fn hostname() -> String {
    if let Some(n) = DEVICE_NAME.get() {
        return n.clone();
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "This computer".into())
}

thread_local! {
    static CONN: RefCell<Option<rusqlite::Connection>> = const { RefCell::new(None) };
}

fn with_conn<T>(ctx: &Ctx, f: impl FnOnce(&rusqlite::Connection) -> anyhow::Result<T>) -> anyhow::Result<T> {
    CONN.with(|cell| {
        let mut b = cell.borrow_mut();
        if b.is_none() {
            let c = ctx.conn()?;
            query::register(&c);
            *b = Some(c);
        }
        f(b.as_ref().unwrap())
    })
}

fn p_i64(p: &Value, k: &str) -> anyhow::Result<i64> {
    p.get(k).and_then(|v| v.as_i64()).ok_or_else(|| anyhow!("missing parameter {k}"))
}
fn p_str<'a>(p: &'a Value, k: &str) -> anyhow::Result<&'a str> {
    p.get(k).and_then(|v| v.as_str()).ok_or_else(|| anyhow!("missing parameter {k}"))
}
fn p_ids(p: &Value, k: &str) -> Vec<i64> {
    p.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default()
}
fn p_u64s(p: &Value, k: &str) -> Vec<u64> {
    p.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_u64()).collect()).unwrap_or_default()
}

impl App {
    fn data_dir(&self) -> std::path::PathBuf {
        self.ctx.db_path.parent().map(Into::into).unwrap_or_default()
    }

    fn sync_status(&self) -> anyhow::Result<Value> {
        let dir = self.data_dir();
        let (device, last, auto) = with_conn(&self.ctx, |c| {
            Ok((sync::device(c, &hostname())?, db::get_setting(c, "sync.last"), db::get_setting(c, "sync.auto") != Some(json!(false))))
        })?;
        let st = self.sync_state.lock();
        Ok(json!({
            "device": device, "last": last, "auto": auto, "configured": drive::client(&dir).is_some(), "signed_in": drive::signed_in(&dir),
            "signing_in": st.sign_in.is_some(), "running": st.running, "error": st.error,
        }))
    }

    /// Tells the interface to read `sync.status` again.
    fn sync_changed(&self) {
        self.ctx.event("sync.changed", json!({}));
    }

    fn sync_drive(&self) -> anyhow::Result<Value> {
        self.sync_state.lock().running = true;
        self.sync_changed();
        let r = drive::Drive::open(&self.data_dir(), Default::default()).and_then(|d| self.sync(&d));
        {
            let mut st = self.sync_state.lock();
            st.running = false;
            st.error = r.as_ref().err().map(|e| format!("{e:#}"));
        }
        self.sync_changed();
        r
    }

    /// Opens a sign-in and returns the address for the browser. The rest
    /// happens in the background, ending with a first sync.
    fn sign_in(self: &Arc<Self>) -> anyhow::Result<Value> {
        let dir = self.data_dir();
        let s = drive::sign_in(drive::client(&dir).ok_or_else(|| anyhow!("Google Drive is not set up"))?, Default::default())?;
        let url = s.url.clone();
        let n: u64 = rand::random();
        {
            let mut st = self.sync_state.lock();
            st.sign_in = Some(n);
            st.error = None;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            let r = s.finish(&dir, std::time::Duration::from_secs(600), || me.sync_state.lock().sign_in != Some(n));
            {
                let mut st = me.sync_state.lock();
                if st.sign_in != Some(n) {
                    return; // cancelled or replaced
                }
                st.sign_in = None;
                st.error = r.as_ref().err().map(|e| format!("{e:#}"));
            }
            me.sync_changed();
            if r.is_ok() {
                let _ = me.sync_drive();
            }
        });
        self.sync_changed();
        Ok(json!({ "url": url }))
    }

    fn save_queue(&self) {
        let q = serde_json::to_value(&*self.player.queue.lock()).unwrap_or_default();
        let _ = db::set_setting(&self.ctx.db.lock(), "queue", &q);
    }

    /// Background syncs: shortly after start, then regularly.
    fn auto_sync(&self) {
        std::thread::sleep(std::time::Duration::from_secs(20));
        loop {
            let on = with_conn(&self.ctx, |c| Ok(db::get_setting(c, "sync.auto") != Some(json!(false)))).unwrap_or(false);
            if on && drive::signed_in(&self.data_dir()) {
                let _ = self.sync_drive(); // the error is kept for the sync page
            }
            std::thread::sleep(SYNC_EVERY);
        }
    }

    /// One sync with the given place, one at a time.
    fn sync(&self, store: &dyn sync::Store) -> anyhow::Result<Value> {
        let _one = self.sync_lock.lock();
        let ctx = &self.ctx;
        let name = hostname();
        if with_conn(ctx, |c| sync::identity_taken(c, store, &name))? {
            snapshot_named(ctx, "before-new-sync-identity")?;
            with_conn(ctx, |c| sync::new_identity(c, &name))?;
        }
        if with_conn(ctx, |c| Ok(db::get_setting(c, "sync.last").is_none()))? {
            snapshot_named(ctx, "before-first-sync")?;
        }
        let r = with_conn(ctx, |c| sync::run(c, store, &name, &self.covers_dir()))?;
        if r.plays_changed || r.activity_changed || r.ratings_changed > 0 {
            ctx.event("tracks.changed", json!({}));
        }
        if r.playlists_changed {
            ctx.event("playlists.changed", json!({}));
        }
        Ok(serde_json::to_value(r)?)
    }

    fn handle(self: &Arc<Self>, method: &str, p: Value) -> anyhow::Result<Value> {
        let ctx = &self.ctx;
        match method {
            "app.ping" => Ok(json!({"pong": true, "version": env!("CARGO_PKG_VERSION")})),
            "app.info" => {
                let roots = self.lib.roots();
                let counts = with_conn(ctx, |c| {
                    Ok(c.query_row(
                        "SELECT COUNT(*), SUM(status=0), SUM(status=1), SUM(status=2), SUM(status=3), SUM(uuid IS NULL),
                         (SELECT COUNT(*) FROM (SELECT uuid FROM files WHERE uuid IS NOT NULL GROUP BY uuid HAVING COUNT(*)>1))
                         FROM files",
                        [],
                        |r| {
                            Ok(json!({"total": r.get::<_, i64>(0)?, "available": r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                               "missing": r.get::<_, Option<i64>>(2)?.unwrap_or(0), "offline": r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                               "unreadable": r.get::<_, Option<i64>>(4)?.unwrap_or(0), "no_uuid": r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                               "conflicts": r.get::<_, i64>(6)?}))
                        },
                    )?)
                })?;
                Ok(json!({
                    "roots": roots.iter().map(|(id, p)| json!({"id": id, "path": p, "online": Path::new(p).is_dir()})).collect::<Vec<_>>(),
                    "counts": counts,
                    "config": &*ctx.cfg.read(),
                    "fields": query::fields_json(),
                    "data_dir": self.data_dir(),
                    "cache_dir": ctx.cache_dir,
                    "devices": output::list_devices(),
                    "formats": library::AUDIO_EXTS,
                    "picture_types": metadata::PICTURE_TYPES,
                    "hostname": hostname(),
                    "os": std::env::consts::OS,
                }))
            }

            // ----------------------------------------------------------- settings
            "config.get" => Ok(serde_json::to_value(&*ctx.cfg.read())?),
            "config.set" => {
                // shallow merge of the given keys
                let old = ctx.cfg.read().clone();
                let mut v = serde_json::to_value(&old)?;
                if let (Some(o), Some(n)) = (v.as_object_mut(), p.as_object()) {
                    for (k, val) in n {
                        o.insert(k.clone(), val.clone());
                    }
                }
                let new: config::EngineConfig = serde_json::from_value(v).context("invalid settings")?;
                let uuid_changed = new.uuid_tag != old.uuid_tag || new.uuid_strict != old.uuid_strict;
                let art_changed = new.folder_art_fallback != old.folder_art_fallback;
                *ctx.cfg.write() = new.clone();
                ctx.save_cfg();
                self.player.reconfigure();
                if uuid_changed {
                    let lib = self.lib.clone();
                    std::thread::spawn(move || {
                        let _ = lib.reidentify();
                    });
                }
                if art_changed {
                    // drop "no artwork" markers so folder images are reconsidered
                    if let Ok(rd) = std::fs::read_dir(ctx.cache_dir.join("art")) {
                        for e in rd.flatten() {
                            if e.path().extension().map(|x| x == "none" || x == "none2").unwrap_or(false) {
                                let _ = std::fs::remove_file(e.path());
                            }
                        }
                    }
                }
                ctx.event("config.changed", serde_json::to_value(&new)?);
                Ok(serde_json::to_value(&new)?)
            }
            "ui.get" => with_conn(ctx, |c| Ok(db::get_setting(c, "ui").unwrap_or(json!({})))),
            "ui.set" => with_conn(ctx, |c| {
                db::set_setting(c, "ui", &p)?;
                Ok(json!(true))
            }),
            "eq.curve" => {
                let eq: config::EqConfig = serde_json::from_value(p).unwrap_or_default();
                Ok(json!(dsp::eq_curve(&eq, 160)))
            }

            // ------------------------------------------------------------ library
            "library.addRoot" => Ok(json!(self.lib.add_root(p_str(&p, "path")?)?)),
            "library.removeRoot" => {
                self.lib.remove_root(p_i64(&p, "id")?, p.get("forget").and_then(|v| v.as_bool()).unwrap_or(false))?;
                Ok(json!(true))
            }
            "library.rescanFolder" => {
                self.lib.rescan_path(p_str(&p, "path")?)?;
                Ok(json!(true))
            }
            "library.rescan" => {
                let lib = self.lib.clone();
                std::thread::spawn(move || {
                    lib.scan_all();
                });
                Ok(json!(true))
            }
            "library.folders" => with_conn(ctx, |c| {
                // folder tree with track counts (including subfolders)
                let mut st = c.prepare("SELECT folder, COUNT(*), SUM(status<>0) FROM files GROUP BY folder")?;
                let rows: Vec<(String, i64, i64)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.filter_map(|r| r.ok()).collect();
                let roots = self.lib.roots();
                Ok(json!({
                    "roots": roots.iter().map(|(id, p)| json!({"id": id, "path": p, "online": Path::new(p).is_dir()})).collect::<Vec<_>>(),
                    "folders": rows.iter().map(|(f, n, u)| json!([f, n, u])).collect::<Vec<_>>(),
                    "sep": std::path::MAIN_SEPARATOR.to_string(),
                }))
            }),
            "library.query" => {
                let req: query::Request = serde_json::from_value(p)?;
                with_conn(ctx, |c| Ok(json!(query::run(c, &req)?)))
            }
            "tracks.get" => {
                let ids = p_ids(&p, "ids");
                with_conn(ctx, |c| Ok(json!(query::rows(c, &ids)?)))
            }
            // the whole library in a compact form, for the phone's interface
            "tracks.brief" => with_conn(ctx, query::brief),
            "tracks.setRating" => {
                let ids = p_ids(&p, "ids");
                let rating = p_i64(&p, "rating")?.clamp(0, 5);
                with_conn(ctx, |c| {
                    let tx = c.unchecked_transaction()?;
                    for id in &ids {
                        let ident: String = tx.query_row("SELECT identity FROM files WHERE id=?1", [id], |r| r.get(0))?;
                        sync::set_rating(&tx, &ident, rating)?;
                    }
                    tx.commit()?;
                    Ok(())
                })?;
                ctx.event("tracks.changed", json!({"ids": ids}));
                Ok(json!(true))
            }
            "library.purge" => {
                // explicit user action: forget entries for missing files (history is kept)
                let ids = p_ids(&p, "ids");
                with_conn(ctx, |c| {
                    let tx = c.unchecked_transaction()?;
                    for id in &ids {
                        if tx.prepare_cached("SELECT 1 FROM files WHERE id=?1 AND status<>0")?.exists([id])? {
                            playlists::detach_files(&tx, &[*id])?;
                            tx.execute("DELETE FROM files WHERE id=?1", [id])?;
                        }
                    }
                    tx.commit()?;
                    Ok(())
                })?;
                ctx.event("library.changed", json!({}));
                ctx.event("playlists.changed", json!({}));
                Ok(json!(true))
            }
            "library.history" => {
                let limit = p.get("limit").and_then(|v| v.as_i64()).unwrap_or(200);
                with_conn(ctx, |c| {
                    let mut st = c.prepare("SELECT h.id, h.file_id, h.ts FROM history h JOIN files f ON f.id=h.file_id ORDER BY h.id DESC LIMIT ?1")?;
                    let v: Vec<Value> = st
                        .query_map([limit], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "file_id": r.get::<_, i64>(1)?, "ts": r.get::<_, i64>(2)?})))?
                        .filter_map(|r| r.ok())
                        .collect();
                    Ok(Value::Array(v))
                })
            }
            "library.clearHistory" => with_conn(ctx, |c| {
                c.execute("DELETE FROM history", [])?;
                Ok(json!(true))
            }),

            // ------------------------------------------------------------- player
            "player.state" => Ok(self.player.state()),
            "player.playSource" => {
                let files = p_ids(&p, "file_ids");
                let start = p.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let label = p.get("label").and_then(|v| v.as_str()).unwrap_or("");
                self.player.play_source(label, &files, start);
                ctx.event("queue.changed", json!({}));
                Ok(json!(true))
            }
            "player.playEntry" => {
                let origin = if p.get("origin").and_then(|v| v.as_str()) == Some("source") { queue::Origin::Source } else { queue::Origin::Queue };
                Ok(json!(self.player.play_entry(origin, p.get("id").and_then(|v| v.as_u64()).unwrap_or(0))))
            }
            "player.toggle" => {
                self.player.toggle();
                Ok(json!(true))
            }
            "player.play" => {
                self.player.resume_play();
                Ok(json!(true))
            }
            "player.pause" => {
                self.player.pause();
                Ok(json!(true))
            }
            "player.next" => {
                self.player.next();
                Ok(json!(true))
            }
            "player.prev" => {
                self.player.prev();
                Ok(json!(true))
            }
            "player.stop" => {
                self.player.stop();
                Ok(json!(true))
            }
            "player.seek" => {
                self.player.seek(p.get("position").and_then(|v| v.as_f64()).unwrap_or(0.0));
                Ok(json!(true))
            }

            "player.fade" => {
                self.player.set_fade(p.get("level").and_then(|v| v.as_f64()).unwrap_or(1.0));
                Ok(json!(true))
            }

            // -------------------------------------------------------------- queue
            "queue.get" => Ok(self.player.queue_view()),
            "queue.add" => {
                let files = p_ids(&p, "file_ids");
                let next = p.get("next").and_then(|v| v.as_bool()).unwrap_or(false);
                let ids = self.player.queue.lock().add(&files, next);
                self.queue_changed();
                Ok(json!(ids))
            }
            "queue.replace" => {
                // discard the queue, fill it and start playing it
                let files = p_ids(&p, "file_ids");
                let start = p.get("index").and_then(|v| v.as_u64()).map(|v| v as usize);
                let shuffle = p.get("shuffle").and_then(|v| v.as_bool());
                let label = p.get("label").and_then(|v| v.as_str()).unwrap_or("");
                let pick = {
                    let mut q = self.player.queue.lock();
                    self.archive_queue(&q);
                    q.replace(label, &files, start, shuffle)
                };
                if let Some(pk) = pick {
                    self.player.play_pick(pk, 0.0);
                }
                self.queue_changed();
                if shuffle.is_some() {
                    self.player.reconfigure();
                }
                Ok(self.player.state())
            }
            "queue.remove" => {
                self.player.queue.lock().remove(&p_u64s(&p, "ids"));
                self.queue_changed();
                Ok(json!(true))
            }
            "queue.move" => {
                let to = p.get("to").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                self.player.queue.lock().move_entries(&p_u64s(&p, "ids"), to);
                self.queue_changed();
                Ok(json!(true))
            }
            // the whole play order at once: sorting, shuffling what is left
            "queue.setOrder" => {
                self.player.queue.lock().set_order(&p_u64s(&p, "ids"));
                self.queue_changed();
                Ok(json!(true))
            }
            "queue.clear" => {
                {
                    let mut q = self.player.queue.lock();
                    self.archive_queue(&q);
                    q.clear();
                }
                self.queue_changed();
                Ok(json!(true))
            }
            "queue.clearPlayed" => {
                self.player.queue.lock().clear_played();
                self.queue_changed();
                Ok(json!(true))
            }
            "queue.setMode" => {
                {
                    let mut q = self.player.queue.lock();
                    if let Some(s) = p.get("shuffle").and_then(|v| v.as_bool()) {
                        if s != q.shuffle {
                            q.set_shuffle(s);
                        }
                    }
                    if let Some(r) = p.get("repeat") {
                        q.repeat = serde_json::from_value(r.clone())?;
                    }
                    if let Some(e) = p.get("end") {
                        q.end = serde_json::from_value(e.clone())?;
                    }
                }
                self.queue_changed();
                self.player.reconfigure();
                Ok(self.player.state())
            }
            "queue.sessions" => with_conn(ctx, |c| {
                let mut st = c.prepare("SELECT id, name, created_at, saved, json FROM queue_sessions ORDER BY saved ASC, id DESC LIMIT 200")?;
                let v: Vec<Value> = st
                    .query_map([], |r| {
                        let j: Value = serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or(Value::Null);
                        Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, Option<String>>(1)?, "created_at": r.get::<_, i64>(2)?,
                                  "saved": r.get::<_, i64>(3)? != 0, "count": j["files"].as_array().map(|a| a.len()).unwrap_or(0),
                                  "files": j["files"].as_array().map(|a| a.iter().take(4).cloned().collect::<Vec<_>>()).unwrap_or_default()}))
                    })?
                    .filter_map(|r| r.ok())
                    .collect();
                Ok(Value::Array(v))
            }),
            "queue.saveSession" => {
                let name = p_str(&p, "name")?.to_string();
                // with an id: keep that session (e.g. the automatic latest one) permanently under a name
                if let Some(id) = p.get("id").and_then(|v| v.as_i64()) {
                    return with_conn(ctx, |c| {
                        c.execute("UPDATE queue_sessions SET name=?1, saved=1 WHERE id=?2", rusqlite::params![name, id])?;
                        Ok(json!(id))
                    });
                }
                let files: Vec<i64> = self.player.queue.lock().queue.order().iter().map(|e| e.file_id).collect();
                with_conn(ctx, |c| {
                    c.execute(
                        "INSERT INTO queue_sessions(name, created_at, saved, json) VALUES(?1,?2,1,?3)",
                        rusqlite::params![name, db::now(), json!({"files": files}).to_string()],
                    )?;
                    Ok(json!(c.last_insert_rowid()))
                })
            }
            "queue.restoreSession" => {
                let id = p_i64(&p, "id")?;
                let append = p.get("append").and_then(|v| v.as_bool()).unwrap_or(false);
                let files: Vec<i64> = with_conn(ctx, |c| {
                    let j: String = c.query_row("SELECT json FROM queue_sessions WHERE id=?1", [id], |r| r.get(0))?;
                    let v: Value = serde_json::from_str(&j)?;
                    Ok(v["files"].as_array().map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default())
                })?;
                {
                    let mut q = self.player.queue.lock();
                    if !append {
                        self.archive_queue(&q);
                        q.clear();
                    }
                    q.add(&files, false);
                }
                self.queue_changed();
                Ok(json!(true))
            }
            "queue.deleteSession" => with_conn(ctx, |c| {
                c.execute("DELETE FROM queue_sessions WHERE id=?1", [p_i64(&p, "id")?])?;
                Ok(json!(true))
            }),

            // ---------------------------------------------------------- playlists
            "playlists.list" => with_conn(ctx, |c| playlists::list(c)),
            "playlists.create" => {
                let r = with_conn(ctx, |c| Ok(json!(playlists::create(c, p_str(&p, "name")?, p.get("kind").and_then(|v| v.as_str()).unwrap_or("static"), p.get("rule"))?)))?;
                let ids = p_ids(&p, "file_ids");
                if !ids.is_empty() {
                    with_conn(ctx, |c| playlists::add(c, r.as_i64().unwrap_or(0), &playlists::entries_for_files(c, &ids), None))?;
                }
                ctx.event("playlists.changed", json!({}));
                Ok(r)
            }
            "playlists.update" => {
                with_conn(ctx, |c| {
                    playlists::update(c, p_i64(&p, "id")?, p.get("name").and_then(|v| v.as_str()), p.get("rule"), p.get("description").and_then(|v| v.as_str()))
                })?;
                ctx.event("playlists.changed", json!({}));
                Ok(json!(true))
            }
            "playlists.delete" => {
                with_conn(ctx, |c| playlists::delete(c, &self.covers_dir(), p_i64(&p, "id")?))?;
                ctx.event("playlists.changed", json!({}));
                Ok(json!(true))
            }
            "playlists.reorder" => {
                with_conn(ctx, |c| playlists::reorder(c, &p_ids(&p, "ids")))?;
                ctx.event("playlists.changed", json!({}));
                Ok(json!(true))
            }
            "playlists.duplicate" => {
                let id = with_conn(ctx, |c| playlists::duplicate(c, &self.covers_dir(), p_i64(&p, "id")?))?;
                ctx.event("playlists.changed", json!({}));
                Ok(json!(id))
            }
            "playlists.summary" => with_conn(ctx, |c| playlists::summary(c, p_i64(&p, "id")?)),
            "playlists.setCover" => {
                use base64::Engine;
                let id = p_i64(&p, "id")?;
                let bytes = if p.get("clear").and_then(|v| v.as_bool()).unwrap_or(false) {
                    None
                } else if let Some(b) = p.get("data_b64").and_then(|v| v.as_str()) {
                    Some(base64::engine::general_purpose::STANDARD.decode(b.trim()).context("invalid image data")?)
                } else {
                    Some(std::fs::read(p_str(&p, "path")?).context("cannot read the image")?)
                };
                with_conn(ctx, |c| playlists::set_cover(c, &self.covers_dir(), id, bytes))?;
                ctx.event("playlists.changed", json!({"id": id}));
                Ok(json!(true))
            }
            "playlists.coverPath" => {
                let id = p_i64(&p, "id")?;
                with_conn(ctx, |c| Ok(json!(playlists::cover_path(c, &self.covers_dir(), id))))
            }
            "playlists.add" => {
                let at = p.get("at").and_then(|v| v.as_u64()).map(|v| v as usize);
                with_conn(ctx, |c| playlists::add(c, p_i64(&p, "id")?, &playlists::entries_for_files(c, &p_ids(&p, "file_ids")), at))?;
                ctx.event("playlists.changed", json!({"id": p["id"]}));
                Ok(json!(true))
            }
            "playlists.remove" => {
                let pos: Vec<usize> = p_ids(&p, "positions").into_iter().map(|x| x as usize).collect();
                with_conn(ctx, |c| playlists::remove(c, p_i64(&p, "id")?, &pos))?;
                ctx.event("playlists.changed", json!({"id": p["id"]}));
                Ok(json!(true))
            }
            "playlists.move" => {
                let pos: Vec<usize> = p_ids(&p, "positions").into_iter().map(|x| x as usize).collect();
                with_conn(ctx, |c| playlists::move_items(c, p_i64(&p, "id")?, &pos, p_i64(&p, "to")? as usize))?;
                ctx.event("playlists.changed", json!({"id": p["id"]}));
                Ok(json!(true))
            }
            "playlists.unresolved" => with_conn(ctx, |c| playlists::unresolved(c, p_i64(&p, "id")?)),
            "playlists.removeUnresolved" => {
                with_conn(ctx, |c| playlists::remove_unresolved(c, p_i64(&p, "id")?))?;
                ctx.event("playlists.changed", json!({"id": p["id"]}));
                Ok(json!(true))
            }
            "playlists.importM3u" => {
                let r = with_conn(ctx, |c| playlists::import_m3u(c, p_str(&p, "path")?))?;
                ctx.event("playlists.changed", json!({}));
                Ok(r)
            }
            "playlists.exportM3u" => {
                let ids = p_ids(&p, "file_ids");
                let rel = p.get("relative").and_then(|v| v.as_bool()).unwrap_or(true);
                with_conn(ctx, |c| Ok(json!(playlists::export_m3u(c, &ids, p_str(&p, "path")?, rel)?)))
            }

            // ------------------------------------------------------------- stats
            "stats.overview" => {
                let range: Option<stats::Range> = p.get("range").and_then(|r| serde_json::from_value(r.clone()).ok());
                let top = p.get("top").and_then(|v| v.as_i64()).unwrap_or(50);
                with_conn(ctx, |c| stats::overview(c, range.as_ref(), top))
            }
            "stats.recap" => {
                let range: stats::Range = serde_json::from_value(p.get("range").cloned().unwrap_or_default())?;
                with_conn(ctx, |c| stats::recap(c, &range))
            }
            "stats.months" => {
                let id = p_i64(&p, "file_id")?;
                with_conn(ctx, |c| {
                    let ident: String = c.query_row("SELECT identity FROM files WHERE id=?1", [id], |r| r.get(0))?;
                    stats::months_for(c, &ident)
                })
            }
            "stats.edit" => {
                let ids = p_ids(&p, "file_ids");
                let n = with_conn(ctx, |c| {
                    if p.get("lifetime").and_then(|v| v.as_bool()).unwrap_or(false) {
                        stats::set_lifetime(c, &ids, p_i64(&p, "value")?)
                    } else {
                        stats::edit_counts(c, &ids, p_str(&p, "month")?, p.get("mode").and_then(|v| v.as_str()).unwrap_or("add"), p_i64(&p, "value")?)
                    }
                })?;
                ctx.event("tracks.changed", json!({"ids": ids}));
                Ok(json!(n))
            }
            "import.preview" => {
                let pv = stats::parse_import(p_str(&p, "path")?)?;
                let source = p.get("source").and_then(|v| v.as_str()).map(String::from).unwrap_or(pv.source_name.clone());
                let lists = playlists::SyncMode::parse(p.get("playlists").and_then(|v| v.as_str()));
                let review = with_conn(ctx, |c| stats::review(c, &pv, &source, lists))?;
                let key: u64 = rand::random::<u32>() as u64;
                self.imports.lock().insert(key, pv);
                Ok(json!({"preview_id": key, "review": review}))
            }
            "import.commit" => {
                let key = p.get("preview_id").and_then(|v| v.as_u64()).ok_or_else(|| anyhow!("preview_id"))?;
                let pv = self.imports.lock().remove(&key).ok_or_else(|| anyhow!("this import preview expired; open the file again"))?;
                let source = p.get("source").and_then(|v| v.as_str()).unwrap_or(&pv.source_name).to_string();
                let mode = p.get("mode").and_then(|v| v.as_str()).unwrap_or("add");
                let inc = p.get("include_unmatched").and_then(|v| v.as_bool()).unwrap_or(false);
                let lists = playlists::SyncMode::parse(p.get("playlists").and_then(|v| v.as_str()));
                let r = with_conn(ctx, |c| stats::commit_import(c, &pv, &source, mode, inc, lists, &self.covers_dir()))?;
                ctx.event("tracks.changed", json!({}));
                ctx.event("playlists.changed", json!({}));
                Ok(r)
            }
            "import.batches" => with_conn(ctx, |c| stats::batches(c)),
            "stats.export" => {
                let source = p.get("source").and_then(|v| v.as_str()).map(String::from).unwrap_or_else(hostname);
                let local = p.get("local_only").and_then(|v| v.as_bool()).unwrap_or(true);
                let covers = p.get("playlists").and_then(|v| v.as_bool()).unwrap_or(true).then(|| self.covers_dir());
                with_conn(ctx, |c| stats::export(c, p_str(&p, "path")?, &source, local, covers.as_deref()))
            }
            "stats.reset" => {
                let ids = p.get("file_ids").and_then(|v| v.as_array()).map(|_| p_ids(&p, "file_ids"));
                // statistics are irreplaceable: keep a copy of the database first
                let snap = snapshot_named(ctx, "before-reset")?;
                let n = with_conn(ctx, |c| stats::reset(c, ids.as_deref()))?;
                ctx.event("tracks.changed", json!({}));
                Ok(json!({"removed": n, "snapshot": snap}))
            }

            // ------------------------------------------------------------ backup
            "backup.export" => {
                let moving = p.get("moving").and_then(|v| v.as_bool()).unwrap_or(false);
                // the new place continues from the cloud's latest state; without a connection the backup alone is enough
                if moving && drive::signed_in(&self.data_dir()) {
                    let _ = self.sync_drive();
                }
                self.save_queue();
                let _one = self.sync_lock.lock();
                let r = with_conn(ctx, |c| {
                    let name = sync::device(c, &hostname())?.name;
                    let r = backup::export(c, &self.covers_dir(), Path::new(p_str(&p, "path")?), &name, moving, p.get("interface").unwrap_or(&Value::Null))?;
                    if moving {
                        backup::moved_away(c)?;
                    }
                    Ok(r)
                })?;
                self.sync_changed();
                Ok(r)
            }
            "backup.inspect" => backup::inspect(Path::new(p_str(&p, "path")?)),
            "backup.import" => {
                let keep = p.get("keep_identity").and_then(|v| v.as_bool()).unwrap_or(false);
                backup::stage(&self.data_dir(), Path::new(p_str(&p, "path")?), keep, &hostname())
            }

            // -------------------------------------------------------------- sync
            "sync.status" => self.sync_status(),
            "sync.now" => self.sync_drive(),
            "sync.signIn" => self.sign_in(),
            "sync.cancelSignIn" => {
                self.sync_state.lock().sign_in = None;
                self.sync_changed();
                Ok(json!(true))
            }
            "sync.signOut" => {
                drive::sign_out(&self.data_dir())?;
                self.sync_state.lock().error = None;
                self.sync_changed();
                Ok(json!(true))
            }
            "sync.setClient" => {
                drive::set_client(&self.data_dir(), Path::new(p_str(&p, "path")?))?;
                self.sync_changed();
                Ok(json!(true))
            }
            "sync.setAuto" => {
                let on = p.get("on").and_then(|v| v.as_bool()).unwrap_or(true);
                with_conn(ctx, |c| {
                    c.execute("DELETE FROM settings WHERE key='sync.moved'", [])?;
                    db::set_setting(c, "sync.auto", &json!(on))
                })?;
                self.sync_changed();
                Ok(json!(true))
            }
            "sync.rename" => {
                let d = with_conn(ctx, |c| sync::rename(c, &hostname(), p_str(&p, "name")?))?;
                self.sync_changed();
                Ok(serde_json::to_value(d)?)
            }
            "sync.folder" => self.sync(&sync::FolderStore(p_str(&p, "path")?.into())),
            "import.rollback" => {
                let r = with_conn(ctx, |c| stats::rollback(c, p_i64(&p, "id")?))?;
                ctx.event("tracks.changed", json!({}));
                ctx.event("playlists.changed", json!({}));
                Ok(r)
            }

            // ---------------------------------------------------------- metadata
            "meta.read" => {
                let ids = p_ids(&p, "file_ids");
                with_conn(ctx, |c| metadata::summarize(c, &ids))
            }
            "meta.picture" => {
                let id = p_i64(&p, "file_id")?;
                let idx = p_i64(&p, "index")? as usize;
                let path: String = with_conn(ctx, |c| Ok(c.query_row("SELECT path FROM files WHERE id=?1", [id], |r| r.get(0))?))?;
                let (data, mime) = ffi::read_picture(Path::new(&path), idx).ok_or_else(|| anyhow!("no such picture"))?;
                use base64::Engine;
                let dims = image::load_from_memory(&data).map(|i| (i.width(), i.height())).unwrap_or((0, 0));
                Ok(json!({"mime": mime, "data_b64": base64::engine::general_purpose::STANDARD.encode(&data), "width": dims.0, "height": dims.1, "bytes": data.len()}))
            }
            "meta.write" => {
                let req: metadata::WriteRequest = serde_json::from_value(p)?;
                let me = self.clone();
                let job: u64 = rand::random::<u32>() as u64;
                std::thread::spawn(move || me.write_job(job, req));
                Ok(json!({"job": job}))
            }

            // ------------------------------------------------------------- UUIDs
            "uuid.tags" => {
                let cfg = ctx.cfg.read().clone();
                with_conn(ctx, |c| uuids::tags(c, &cfg))
            }
            "uuid.plan" => {
                let req: uuids::Request = serde_json::from_value(p)?;
                let cfg = ctx.cfg.read().clone();
                with_conn(ctx, |c| uuids::plan(c, &cfg, &req))
            }
            "uuid.assign" => {
                let req: uuids::Request = serde_json::from_value(p)?;
                let cfg = ctx.cfg.read().clone();
                if uuids::tag_name(&cfg).is_empty() || req.tag.trim().to_uppercase() != uuids::tag_name(&cfg) {
                    return Err(anyhow!("the UUID tag has changed; please check and start again"));
                }
                let ids = with_conn(ctx, |c| uuids::targets(c, &cfg, &req))?;
                let job: u64 = rand::random::<u32>() as u64;
                let total = ids.len();
                let me = self.clone();
                std::thread::spawn(move || me.uuid_job(job, cfg, req, ids));
                Ok(json!({"job": job, "total": total}))
            }
            "uuid.cancel" => {
                self.cancelled.lock().insert(p.get("job").and_then(|v| v.as_u64()).unwrap_or(0));
                Ok(json!(true))
            }

            // ------------------------------------------------------------ artwork
            "art.get" => {
                let id = p_i64(&p, "file_id")?;
                let kind = p.get("kind").and_then(|v| v.as_str()).unwrap_or("thumb").to_string();
                with_conn(ctx, |c| {
                    Ok(match artwork::get(ctx, c, id, &kind) {
                        Some((path, meta)) => json!({"path": path, "meta": meta}),
                        None => Value::Null,
                    })
                })
            }

            // ------------------------------------------------------------- storage
            "storage.info" => Ok(storage::info(ctx)),
            "storage.clearArt" => Ok(storage::clear_art(ctx)),
            "storage.deleteSnapshot" => storage::delete_snapshot(ctx, p_str(&p, "name")?),
            "storage.pruneSnapshots" => {
                let keep = p.get("keep").and_then(|v| v.as_u64()).unwrap_or(3) as usize;
                Ok(storage::prune_snapshots(ctx, keep))
            }

            // ------------------------------------------------------------- lyrics
            "lyrics.get" => {
                let id = p_i64(&p, "file_id")?;
                let path: String = with_conn(ctx, |c| Ok(c.query_row("SELECT path FROM files WHERE id=?1", [id], |r| r.get(0))?))?;
                Ok(lyrics::embedded(Path::new(&path)))
            }
            "lyrics.search" => {
                let artist = p.get("artist").and_then(|v| v.as_str()).unwrap_or("");
                let title = p_str(&p, "title")?;
                let dur = p.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
                lyrics::search_online(artist, title, "", dur)
            }
            "lyrics.fetchMany" => {
                let ids = p_ids(&p, "file_ids");
                let overwrite = p.get("overwrite").and_then(|v| v.as_bool()).unwrap_or(false);
                let synced = p.get("prefer_synced").and_then(|v| v.as_bool()).unwrap_or(true);
                let job: u64 = rand::random::<u32>() as u64;
                let me = self.clone();
                std::thread::spawn(move || me.lyrics_job(job, ids, overwrite, synced));
                Ok(json!({"job": job}))
            }
            "lyrics.candidates" => {
                // online matches for one track, for review in the lyrics window
                let id = p_i64(&p, "file_id")?;
                type Row = (String, Option<String>, Option<String>, Option<String>, f64, String);
                let (path, artist, title, album, dur, filename): Row = with_conn(ctx, |c| {
                    Ok(c.query_row(
                        "SELECT path, artist, title, album, COALESCE(duration,0), filename FROM files WHERE id=?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                    )?)
                })?;
                let title = p.get("title").and_then(|v| v.as_str()).map(String::from).or(title.filter(|t| !t.trim().is_empty())).unwrap_or_else(|| {
                    Path::new(&filename).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or(filename.clone())
                });
                // first artist only: "A; B" rarely matches as a whole
                let artist = p
                    .get("artist")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| artist.as_deref().map(ffi::split_value).and_then(|v| v.into_iter().next()).unwrap_or_default());
                let album = if p.get("title").is_some() || p.get("artist").is_some() { String::new() } else { album.unwrap_or_default() };
                let items = lyrics::candidates(&artist, &title, &album, dur)?;
                let best = lyrics::best_index(&items, dur);
                Ok(json!({"artist": artist, "title": title, "duration": dur, "candidates": items, "best": best, "existing": lyrics::embedded(Path::new(&path))}))
            }
            "lyrics.write" => {
                // reviewed lyrics, one text per track, written in the background
                let items: Vec<(i64, String)> = p
                    .get("items")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| Some((x.get("file_id")?.as_i64()?, x.get("text")?.as_str()?.to_string()))).collect())
                    .unwrap_or_default();
                let job: u64 = rand::random::<u32>() as u64;
                let me = self.clone();
                std::thread::spawn(move || me.lyrics_write_job(job, items));
                Ok(json!({"job": job}))
            }
            "lyrics.cancel" => {
                self.cancelled.lock().insert(p.get("job").and_then(|v| v.as_u64()).unwrap_or(0));
                Ok(json!(true))
            }
            "viz.set" => {
                let on = p.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                let bands = p.get("bands").and_then(|v| v.as_u64()).unwrap_or(48) as usize;
                self.player.set_viz(on, bands);
                Ok(json!(true))
            }
            "lyrics.parse" => {
                let t = p_str(&p, "text")?;
                Ok(json!({"synced": lyrics::is_synced(t), "lines": lyrics::parse_lrc(t).into_iter().map(|(a, b)| json!([a, b])).collect::<Vec<_>>()}))
            }

            "devices.list" => Ok(json!(output::list_devices())),
            _ => Err(anyhow!("unknown method {method}")),
        }
    }

    fn covers_dir(&self) -> std::path::PathBuf {
        self.ctx.db_path.parent().map(|d| d.join("playlist-covers")).unwrap_or_else(|| "playlist-covers".into())
    }

    /// Embeds `text` as the lyrics of one file (into its existing lyrics tag,
    /// else LYRICS) and refreshes its library row.
    fn write_lyrics(&self, id: i64, text: &str) -> anyhow::Result<()> {
        let cfg = self.ctx.cfg.read().clone();
        let (path, root, status): (String, i64, i64) =
            with_conn(&self.ctx, |c| Ok(c.query_row("SELECT path, root_id, status FROM files WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?))?;
        if status != library::STATUS_OK {
            anyhow::bail!("file is not available");
        }
        let key = ffi::read_tags(Path::new(&path))
            .props
            .keys()
            .find(|k| k.as_str() == "LYRICS" || k.starts_with("LYRICS:"))
            .cloned()
            .unwrap_or_else(|| "LYRICS".into());
        let _g = self.write_lock.lock();
        let r = metadata::write_file(Path::new(&path), &[(key, vec![text.to_string()])], &[], &mut std::collections::BTreeMap::new());
        let fresh = library::read_file(Path::new(&path), &cfg);
        let _ = with_conn(&self.ctx, |c| {
            library::update_row(c, id, root, &fresh)?;
            Ok(())
        });
        r.map(|_| ())
    }

    fn lyrics_write_job(self: Arc<Self>, job: u64, items: Vec<(i64, String)>) {
        let total = items.len();
        let (mut ok, mut failed) = (0usize, 0usize);
        let mut errors = vec![];
        let mut written = vec![];
        for (i, (id, text)) in items.iter().enumerate() {
            if self.cancelled.lock().remove(&job) {
                break;
            }
            match self.write_lyrics(*id, text) {
                Ok(()) => {
                    ok += 1;
                    written.push(*id);
                }
                Err(e) => {
                    failed += 1;
                    let name: String = with_conn(&self.ctx, |c| {
                        Ok(c.query_row("SELECT COALESCE(title, filename) FROM files WHERE id=?1", [id], |r| r.get(0))?)
                    })
                    .unwrap_or_else(|_| format!("#{id}"));
                    errors.push(json!({"id": id, "error": format!("{name}: {e:#}")}));
                }
            }
            self.ctx.event("lyrics.writeProgress", json!({"job": job, "done": i + 1, "total": total, "id": id}));
        }
        if !written.is_empty() {
            let _ = with_conn(&self.ctx, |c| db::rebuild_counts(c));
            self.ctx.event("tracks.changed", json!({"ids": written}));
        }
        self.ctx.event("lyrics.writeDone", json!({"job": job, "total": total, "ok": ok, "failed": failed, "written": written, "errors": errors}));
    }

    /// Finds and embeds lyrics for many tracks (first good LRCLIB match).
    fn lyrics_job(self: Arc<Self>, job: u64, ids: Vec<i64>, overwrite: bool, prefer_synced: bool) {
        let ctx = &self.ctx;
        let cfg = ctx.cfg.read().clone();
        let total = ids.len();
        let (mut found, mut skipped, mut notfound, mut failed) = (0usize, 0usize, 0usize, 0usize);
        let mut errors: Vec<String> = vec![];
        let mut written: Vec<i64> = vec![];
        let mut net_errors = 0;
        for (i, id) in ids.iter().enumerate() {
            if self.cancelled.lock().remove(&job) {
                break;
            }
            type Row = (String, i64, i64, Option<String>, Option<String>, Option<String>, f64, i64, String);
            let row: Option<Row> = with_conn(ctx, |c| {
                Ok(c.query_row(
                    "SELECT path, root_id, status, artist, title, album, COALESCE(duration,0), has_lyrics, filename FROM files WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)),
                )?)
            })
            .ok();
            let current = row.as_ref().map(|r| r.4.clone().unwrap_or_else(|| r.8.clone())).unwrap_or_default();
            match row {
                None => failed += 1,
                Some((_, _, st, ..)) if st != library::STATUS_OK => {
                    failed += 1;
                    errors.push(format!("{current}: file is not available"));
                }
                Some((_, _, _, _, _, _, _, has, _)) if has != 0 && !overwrite => skipped += 1,
                Some((path, root, _, artist, title, album, dur, _, filename)) => {
                    let title = title.unwrap_or_else(|| Path::new(&filename).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or(filename.clone()));
                    // first artist only: "A; B" rarely matches as a whole
                    let artist = artist.as_deref().map(ffi::split_value).and_then(|v| v.into_iter().next()).unwrap_or_default();
                    match lyrics::best_match(&artist, &title, album.as_deref().unwrap_or(""), dur, prefer_synced) {
                        Ok(Some(text)) => {
                            net_errors = 0;
                            let key = ffi::read_tags(Path::new(&path))
                                .props
                                .keys()
                                .find(|k| k.as_str() == "LYRICS" || k.starts_with("LYRICS:"))
                                .cloned()
                                .unwrap_or_else(|| "LYRICS".into());
                            let _g = self.write_lock.lock();
                            let r = metadata::write_file(Path::new(&path), &[(key, vec![text])], &[], &mut std::collections::BTreeMap::new());
                            let fresh = library::read_file(Path::new(&path), &cfg);
                            let _ = with_conn(ctx, |c| {
                                library::update_row(c, *id, root, &fresh)?;
                                Ok(())
                            });
                            match r {
                                Ok(_) => {
                                    found += 1;
                                    written.push(*id);
                                }
                                Err(e) => {
                                    failed += 1;
                                    errors.push(format!("{title}: {e}"));
                                }
                            }
                        }
                        Ok(None) => {
                            net_errors = 0;
                            notfound += 1;
                        }
                        Err(e) => {
                            failed += 1;
                            net_errors += 1;
                            errors.push(format!("{title}: {e}"));
                            if net_errors >= 5 {
                                errors.push("stopped: the lyrics service cannot be reached".into());
                                break;
                            }
                        }
                    }
                }
            }
            ctx.event(
                "lyrics.progress",
                json!({"job": job, "done": i + 1, "total": total, "found": found, "skipped": skipped, "notfound": notfound, "failed": failed, "current": current}),
            );
        }
        self.cancelled.lock().remove(&job);
        if !written.is_empty() {
            let _ = with_conn(ctx, |c| db::rebuild_counts(c));
            ctx.event("tracks.changed", json!({"ids": written}));
        }
        ctx.event(
            "lyrics.done",
            json!({"job": job, "total": total, "found": found, "skipped": skipped, "notfound": notfound, "failed": failed, "errors": errors.into_iter().take(30).collect::<Vec<_>>()}),
        );
    }

    fn queue_changed(&self) {
        self.player.mark_queue_dirty();
        self.ctx.event("queue.changed", json!({}));
    }

    /// Keeps the queue that is about to be replaced in the single automatic
    /// "Latest session" slot (overwriting the previous one). Sessions the user
    /// saved (saved=1) are never touched here.
    fn archive_queue(&self, q: &queue::Queue) {
        let list = if q.queue.items.is_empty() { &q.source } else { &q.queue };
        let files: Vec<i64> = list.order().iter().map(|e| e.file_id).collect();
        if files.is_empty() {
            return;
        }
        let _ = with_conn(&self.ctx, |c| {
            let tx = c.unchecked_transaction()?;
            tx.execute("DELETE FROM queue_sessions WHERE saved=0", [])?;
            tx.execute(
                "INSERT INTO queue_sessions(name, created_at, saved, json) VALUES(NULL,?1,0,?2)",
                rusqlite::params![db::now(), json!({"files": files}).to_string()],
            )?;
            tx.commit()?;
            Ok(())
        });
    }

    fn write_job(self: Arc<Self>, job: u64, req: metadata::WriteRequest) {
        let _g = self.write_lock.lock();
        let ctx = &self.ctx;
        let set: Vec<(String, Vec<String>)> = req
            .set
            .iter()
            .map(|(k, v)| (k.to_uppercase(), v.clone().unwrap_or_default().into_iter().filter(|s| !s.is_empty()).collect()))
            .collect();
        let mut loaded = std::collections::BTreeMap::new();
        let total = req.file_ids.len();
        let mut results = vec![];
        let mut identified = false;
        let cfg = ctx.cfg.read().clone();
        for (i, id) in req.file_ids.iter().enumerate() {
            let row: Option<(String, i64, i64)> = with_conn(ctx, |c| Ok(c.query_row("SELECT path, root_id, status FROM files WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?)).ok();
            let res = match row {
                None => Err(anyhow!("unknown track")),
                Some((_, _, st)) if st != library::STATUS_OK => Err(anyhow!("file is not available")),
                Some((path, root, _)) => {
                    let r = metadata::write_file(Path::new(&path), &set, &req.pictures, &mut loaded);
                    // refresh the library entry from the file
                    let row = library::read_file(Path::new(&path), &cfg);
                    identified |= with_conn(ctx, |c| uuids::refresh(c, *id, root, &row)).unwrap_or(false);
                    r
                }
            };
            results.push(match res {
                Ok(w) => json!({"id": id, "ok": true, "warnings": w}),
                Err(e) => json!({"id": id, "ok": false, "error": e.to_string()}),
            });
            ctx.event("meta.progress", json!({"job": job, "done": i + 1, "total": total}));
        }
        let _ = with_conn(ctx, |c| db::rebuild_counts(c));
        ctx.event("meta.done", json!({"job": job, "results": results}));
        ctx.event("tracks.changed", json!({"ids": req.file_ids}));
        if identified {
            // the numbers in Library health are different now
            ctx.event("library.changed", json!({}));
        }
    }

    /// Writes UUIDs into `ids`, one file at a time (see `uuids`).
    fn uuid_job(self: Arc<Self>, job: u64, cfg: config::EngineConfig, req: uuids::Request, ids: Vec<i64>) {
        let ctx = &self.ctx;
        let total = ids.len();
        let (mut done, mut written, mut skipped) = (0usize, 0usize, 0usize);
        let mut errors: Vec<String> = vec![];
        let mut replaced = uuids::Replaced::new(&self.data_dir(), &uuids::tag_name(&cfg));
        let mut stopped = false;
        for id in &ids {
            // also when another tag is chosen meanwhile: this one is no longer wanted
            if self.cancelled.lock().remove(&job) || !uuids::same_rules(&ctx.cfg.read(), &cfg) {
                stopped = true;
                break;
            }
            let name: String =
                with_conn(ctx, |c| Ok(c.query_row("SELECT filename FROM files WHERE id=?1", [id], |r| r.get(0))?)).unwrap_or_else(|_| format!("#{id}"));
            ctx.event("uuid.progress", json!({"job": job, "done": done, "total": total, "current": name}));
            let r = {
                let _g = self.write_lock.lock();
                with_conn(ctx, |c| uuids::give(c, &cfg, *id, &req, &mut replaced))
            };
            match r {
                Ok(uuids::Outcome::Written) => written += 1,
                Ok(uuids::Outcome::Skipped) => skipped += 1,
                Err(e) => errors.push(format!("{name}: {e:#}")),
            }
            done += 1;
        }
        self.cancelled.lock().remove(&job);
        if !uuids::same_rules(&ctx.cfg.read(), &cfg) {
            // the last file was still recognised by the old tag
            let _ = self.lib.reidentify();
        }
        let _ = with_conn(ctx, |c| db::rebuild_counts(c));
        ctx.event(
            "uuid.done",
            json!({"job": job, "total": total, "written": written, "skipped": skipped, "failed": errors.len(), "errors": errors,
                   "stopped": stopped, "renew": req.renew, "replaced": replaced.path()}),
        );
        ctx.event("library.changed", json!({}));
        ctx.event("playlists.changed", json!({}));
    }
}

/// The running engine, whoever talks to it (a pipe on the desktop, JNI on Android).
#[derive(Clone)]
pub struct Engine(Arc<App>);

impl Engine {
    /// Opens the database and starts everything that runs in the background.
    pub fn start(db_path: std::path::PathBuf, emit: ctx::Emitter) -> anyhow::Result<Engine> {
        // an import the user asked for before the restart
        let restored = backup::apply(&db_path);
        let ctx = Ctx::new(db_path, emit)?;
        if let Err(e) = restored {
            ctx.event("library.warning", json!({"message": format!("The backup could not be imported: {e:#}")}));
        }
        // automatic rolling snapshot of the personal database (statistics are irreplaceable)
        snapshot_db(&ctx);
        // Earlier versions cached the original full-size cover bytes in `.full`
        // files; those are replaced by resized JPEGs (`.full.jpg`). Drop the old ones.
        let _ = storage::cleanup_legacy(&ctx);
        // upgrade rows written by older versions (sort keys, ';' multi-values)
        if let Err(e) = library::migrate_format(&ctx.db.lock()) {
            eprintln!("library format upgrade failed: {e:#}");
        }
        if let Err(e) = library::migrate_verbatim_paths(&ctx.db.lock()) {
            eprintln!("library path upgrade failed: {e:#}");
        }
        let lib = library::Library::new(ctx.clone());
        let player = player::Player::new(ctx.clone());
        let app = Arc::new(App {
            ctx: ctx.clone(),
            lib: lib.clone(),
            player,
            imports: Mutex::new(HashMap::new()),
            write_lock: Mutex::new(()),
            sync_lock: Mutex::new(()),
            sync_state: Default::default(),
            cancelled: Mutex::new(Default::default()),
        });
        lib.restart_watcher();
        {
            let l = lib.clone();
            std::thread::spawn(move || {
                l.scan_all();
                l.run_background();
            });
        }
        {
            let app = app.clone();
            std::thread::spawn(move || app.auto_sync());
        }
        Ok(Engine(app))
    }

    pub fn event(&self, name: &str, data: Value) {
        self.0.ctx.event(name, data)
    }

    /// Handles one request. Can take a while; meant for worker threads.
    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.0.handle(method, params))) {
            Ok(r) => r.map_err(|e| format!("{e:#}")),
            Err(_) => Err("internal error".into()),
        }
    }

    /// Keeps the queue for the next start.
    pub fn save(&self) {
        self.0.save_queue();
    }
}

/// The desktop program: JSON lines over stdin/stdout until stdin closes.
pub fn run_stdio() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) == Some("--probe") {
        for a in &args[2..] {
            let t = ffi::read_tags(Path::new(a));
            println!("{}", serde_json::to_string_pretty(&t).unwrap());
        }
        return;
    }
    let emit: ctx::Emitter = Arc::new(|name: &str, data: Value| ctx::stdout_line(&json!({"event": name, "data": data})));
    let db_path = std::env::var("MOTHTUNE_DB").map(Into::into).unwrap_or_else(|_| db::db_path());
    let engine = match Engine::start(db_path, emit) {
        Ok(e) => e,
        Err(e) => {
            ctx::stdout_line(&json!({"event": "fatal", "data": {"message": e.to_string()}}));
            std::process::exit(1);
        }
    };
    // request workers
    let (tx, rx) = crossbeam_channel::unbounded::<Value>();
    for _ in 0..6 {
        let (rx, engine) = (rx.clone(), engine.clone());
        std::thread::spawn(move || {
            for msg in rx.iter() {
                let id = msg.get("id").cloned().unwrap_or(Value::Null);
                let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
                let params = msg.get("params").cloned().unwrap_or(Value::Null);
                ctx::stdout_line(&match engine.call(method, params) {
                    Ok(v) => json!({"id": id, "result": v}),
                    Err(e) => json!({"id": id, "error": e}),
                });
            }
        });
    }
    engine.event("ready", json!({"version": env!("CARGO_PKG_VERSION")}));
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(&line) {
            Ok(v) => {
                let _ = tx.send(v);
            }
            Err(e) => ctx::stdout_line(&json!({"event": "error", "data": {"message": format!("bad request: {e}")}})),
        }
    }
    // stdin closed: the UI is gone; persist state and exit
    engine.save();
}

/// A named copy of the database in the snapshots folder (kept until deleted).
fn snapshot_named(ctx: &Ctx, name: &str) -> anyhow::Result<String> {
    let dir = ctx.db_path.parent().map(|p| p.join("snapshots")).unwrap_or_default();
    std::fs::create_dir_all(&dir)?;
    let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string();
    let target = dir.join(format!("{name}-{stamp}.db"));
    let c = ctx.db.lock();
    c.execute("VACUUM INTO ?1", [target.to_string_lossy()]).context("could not save a safety copy of the database")?;
    Ok(target.to_string_lossy().to_string())
}

fn snapshot_db(ctx: &Ctx) {
    let dir = ctx.db_path.parent().map(|p| p.join("snapshots")).unwrap_or_default();
    let _ = std::fs::create_dir_all(&dir);
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let target = dir.join(format!("library-{day}.db"));
    if target.exists() {
        return;
    }
    let c = ctx.db.lock();
    let _ = c.execute("VACUUM INTO ?1", [target.to_string_lossy()]);
    // keep the 10 most recent snapshots
    if let Ok(rd) = std::fs::read_dir(&dir) {
        // only the daily copies rotate; named safety copies (before-reset-…) stay
        let mut v: Vec<_> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("library-")).unwrap_or(false))
            .collect();
        v.sort();
        while v.len() > 10 {
            let _ = std::fs::remove_file(v.remove(0));
        }
    }
}
