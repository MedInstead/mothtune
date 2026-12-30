//! SQLite storage: library cache, user data (ratings, plays), playlists, settings.
//!
//! Audio files are the source of truth for tags; this database is the source of
//! truth for everything personal (ratings, play history, playlists, settings).
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

pub const SCHEMA_VERSION: i64 = 1;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS roots(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  added_at INTEGER NOT NULL
);

-- One row per physical file. `id` is internal to this database only and is
-- never written anywhere: it is NOT a track UUID.
CREATE TABLE IF NOT EXISTS files(
  id INTEGER PRIMARY KEY,
  root_id INTEGER NOT NULL,
  path TEXT UNIQUE NOT NULL,
  folder TEXT NOT NULL,
  filename TEXT NOT NULL,
  sort_key TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 0,      -- 0 available, 1 missing, 2 offline, 3 unreadable
  missing_since INTEGER,
  fingerprint TEXT,
  uuid TEXT,                               -- as in the configured UUID tag of the file
  identity TEXT NOT NULL DEFAULT '',       -- 'u:<uuid>' or 'f:<id>'
  title TEXT, artist TEXT, album TEXT, albumartist TEXT, genre TEXT, composer TEXT,
  date TEXT, year INTEGER, tracknumber INTEGER, totaltracks INTEGER, discnumber INTEGER,
  comment TEXT, label TEXT,
  ext TEXT, codec TEXT, container TEXT, bitrate INTEGER, samplerate INTEGER, bitdepth INTEGER,
  channels INTEGER, duration REAL,
  rg_track_gain REAL, rg_track_peak REAL, rg_album_gain REAL, rg_album_peak REAL,
  pictures INTEGER NOT NULL DEFAULT 0,
  has_lyrics INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT NOT NULL DEFAULT '{}',
  search_text TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL DEFAULT 0,
  scanned_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS files_sort ON files(sort_key);
CREATE INDEX IF NOT EXISTS files_folder ON files(folder);
CREATE INDEX IF NOT EXISTS files_uuid ON files(uuid);
CREATE INDEX IF NOT EXISTS files_identity ON files(identity);
CREATE INDEX IF NOT EXISTS files_fp ON files(fingerprint);

-- Ratings keyed by identity ('u:<uuid>' or 'f:<file id>')
CREATE TABLE IF NOT EXISTS ratings(identity TEXT PRIMARY KEY, rating INTEGER NOT NULL);

-- When a rating last changed (ms). A row without a rating means it was cleared.
CREATE TABLE IF NOT EXISTS rating_log(identity TEXT PRIMARY KEY, at INTEGER NOT NULL);

-- Play-count resets (ms), so they reach other devices; '*' = everything.
CREATE TABLE IF NOT EXISTS resets(identity TEXT PRIMARY KEY, at INTEGER NOT NULL);

-- Automatic plays: one row per counted play (event log, never a counter).
CREATE TABLE IF NOT EXISTS plays(
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL,
  uuid TEXT,
  ts INTEGER NOT NULL,          -- unix seconds when the threshold was reached
  day TEXT NOT NULL,            -- local YYYY-MM-DD
  month TEXT NOT NULL           -- local YYYY-MM
);
CREATE INDEX IF NOT EXISTS plays_month ON plays(month);
CREATE INDEX IF NOT EXISTS plays_file ON plays(file_id);

-- Automatic plays counted on other synced devices, per track and day.
-- Replaced from each device's sync file; local plays are never stored here.
CREATE TABLE IF NOT EXISTS sync_daily(
  device_id TEXT NOT NULL,
  identity TEXT NOT NULL,
  day TEXT NOT NULL,
  plays INTEGER NOT NULL,
  PRIMARY KEY(device_id, identity, day)
);
CREATE INDEX IF NOT EXISTS sync_daily_day ON sync_daily(day);

-- Manual edits and imports: signed monthly deltas.
CREATE TABLE IF NOT EXISTS adjustments(
  id INTEGER PRIMARY KEY,
  identity TEXT NOT NULL,
  month TEXT NOT NULL,
  delta INTEGER NOT NULL,
  kind TEXT NOT NULL,           -- 'manual' | 'import'
  batch_id INTEGER,
  created_at INTEGER NOT NULL,
  moved_from TEXT               -- the 'f:<id>' it had before the UUID tag was changed
);
CREATE INDEX IF NOT EXISTS adj_identity ON adjustments(identity);
CREATE INDEX IF NOT EXISTS adj_month ON adjustments(month);

CREATE TABLE IF NOT EXISTS import_batches(
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  mode TEXT NOT NULL,
  records INTEGER NOT NULL,
  matched INTEGER NOT NULL,
  plays INTEGER NOT NULL,
  report_json TEXT NOT NULL,
  rolled_back INTEGER NOT NULL DEFAULT 0,
  device_id TEXT                -- installation the numbers come from, when known
);

-- Cached totals per identity (rebuilt from plays + adjustments).
CREATE TABLE IF NOT EXISTS counts(
  identity TEXT PRIMARY KEY,
  total INTEGER NOT NULL,
  last_played INTEGER
);

-- Recently played (track starts), separate from statistics.
CREATE TABLE IF NOT EXISTS history(
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL,
  ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlists(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,           -- 'static' | 'smart'
  rule_json TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  cover TEXT,
  description TEXT,
  uuid TEXT,                    -- stable playlist id, used when syncing between installations
  history TEXT,                 -- JSON: versions (updated_at) received by import or already merged
  shared TEXT,                  -- JSON: versions exported from here
  updated_at INTEGER NOT NULL DEFAULT 0, -- ms since epoch of the last content change
  deleted_at INTEGER            -- ms since epoch; tombstones are kept for sync
);
-- Entries reference a track by identity ('u:<uuid>', or 'f:<file id>' for a
-- file without UUID), so they survive moves, renames and format changes.
-- 'p:<relative path>' marks an imported entry still waiting for its file.
CREATE TABLE IF NOT EXISTS playlist_items(
  id INTEGER PRIMARY KEY,
  playlist_id INTEGER NOT NULL,
  pos INTEGER NOT NULL,
  identity TEXT NOT NULL,
  hint TEXT                     -- JSON path/artist/title of a track not in this library
);
CREATE INDEX IF NOT EXISTS pli ON playlist_items(playlist_id, pos);

-- State of playlists before an import, so Statistics -> Imports -> Undo can
-- restore them together with the play counts.
CREATE TABLE IF NOT EXISTS import_playlist_backup(
  batch_id INTEGER NOT NULL,
  playlist_uuid TEXT NOT NULL,
  row_json TEXT,                -- NULL: the import created the playlist
  items_json TEXT,
  applied_at INTEGER            -- updated_at right after the import
);
CREATE INDEX IF NOT EXISTS ipb_batch ON import_playlist_backup(batch_id);

CREATE TABLE IF NOT EXISTS queue_sessions(
  id INTEGER PRIMARY KEY,
  name TEXT,
  created_at INTEGER NOT NULL,
  saved INTEGER NOT NULL DEFAULT 0,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
"#;

pub fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("MOTHTUNE_DATA_DIR") {
        return PathBuf::from(d);
    }
    dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("mothtune")
}

pub fn db_path() -> PathBuf {
    data_dir().join("library.db")
}

pub fn open(path: &Path) -> anyhow::Result<Connection> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let c = Connection::open(path)?;
    c.busy_timeout(std::time::Duration::from_secs(10))?;
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF; PRAGMA temp_store=MEMORY;")?;
    Ok(c)
}

pub fn init(c: &Connection) -> anyhow::Result<()> {
    c.execute_batch(SCHEMA)?;
    // columns added after the first release
    add_column(c, "playlists", "cover", "TEXT")?;
    add_column(c, "playlists", "description", "TEXT")?;
    add_column(c, "playlists", "uuid", "TEXT")?;
    add_column(c, "playlists", "updated_at", "INTEGER NOT NULL DEFAULT 0")?;
    add_column(c, "playlists", "deleted_at", "INTEGER")?;
    add_column(c, "playlists", "history", "TEXT")?;
    add_column(c, "playlists", "shared", "TEXT")?;
    add_column(c, "import_batches", "device_id", "TEXT")?;
    add_column(c, "adjustments", "moved_from", "TEXT")?;
    migrate_playlists(c)?;
    // only one automatic "latest session" is kept (older versions kept 30)
    c.execute("DELETE FROM queue_sessions WHERE saved=0 AND id <> (SELECT MAX(id) FROM queue_sessions WHERE saved=0)", [])?;
    c.execute("INSERT OR IGNORE INTO meta(key,value) VALUES('schema',?1)", params![SCHEMA_VERSION.to_string()])?;
    Ok(())
}

fn has_column(c: &Connection, table: &str, col: &str) -> anyhow::Result<bool> {
    Ok(c.prepare(&format!("SELECT 1 FROM pragma_table_info('{table}') WHERE name=?1"))?.exists([col])?)
}

fn add_column(c: &Connection, table: &str, col: &str, decl: &str) -> anyhow::Result<()> {
    if !has_column(c, table, col)? {
        c.execute(&format!("ALTER TABLE {table} ADD COLUMN {col} {decl}"), [])?;
    }
    Ok(())
}

/// One-time upgrade of the playlist tables:
/// * every playlist gets a stable sync id (`uuid`) and a millisecond timestamp;
/// * entries from the old `file_id` layout are converted to track identities
///   (`u:<uuid>` / `f:<file id>`), so they follow the same identity as ratings
///   and play counts. Entries whose file row is already gone are dropped.
fn migrate_playlists(c: &Connection) -> anyhow::Result<()> {
    let missing: Vec<i64> = {
        let mut st = c.prepare("SELECT id FROM playlists WHERE uuid IS NULL OR uuid=''")?;
        let rows = st.query_map([], |r| r.get::<_, i64>(0))?;
        rows.flatten().collect()
    };
    for id in missing {
        c.execute("UPDATE playlists SET uuid=?1 WHERE id=?2", params![new_uuid(), id])?;
    }
    c.execute("UPDATE playlists SET updated_at=created_at*1000 WHERE updated_at=0", [])?;
    c.execute("CREATE UNIQUE INDEX IF NOT EXISTS playlists_uuid ON playlists(uuid)", [])?;
    if !has_column(c, "playlist_items", "identity")? {
        // older versions cannot read the new layout: leave them a way back
        if let Some(dir) = c.path().filter(|p| !p.is_empty()).and_then(|p| Path::new(p).parent()) {
            let dir = dir.join("snapshots");
            let target = dir.join("before-playlist-upgrade.db");
            if std::fs::create_dir_all(&dir).is_ok() && !target.exists() {
                let _ = c.execute("VACUUM INTO ?1", [target.to_string_lossy()]);
            }
        }
        let tx = c.unchecked_transaction()?;
        tx.execute_batch(
            r#"
            ALTER TABLE playlist_items RENAME TO playlist_items_old;
            CREATE TABLE playlist_items(
              id INTEGER PRIMARY KEY,
              playlist_id INTEGER NOT NULL,
              pos INTEGER NOT NULL,
              identity TEXT NOT NULL,
              hint TEXT
            );
            INSERT INTO playlist_items(playlist_id, pos, identity)
              SELECT i.playlist_id, i.pos,
                     CASE WHEN COALESCE(f.uuid,'')<>'' THEN 'u:' || f.uuid
                          WHEN COALESCE(f.identity,'')<>'' THEN f.identity
                          ELSE 'f:' || i.file_id END
              FROM playlist_items_old i JOIN files f ON f.id=i.file_id ORDER BY i.playlist_id, i.pos, i.id;
            DROP TABLE playlist_items_old;
            CREATE INDEX IF NOT EXISTS pli ON playlist_items(playlist_id, pos);
            "#,
        )?;
        tx.commit()?;
    }
    // not part of SCHEMA: the column does not exist before the upgrade above
    c.execute("CREATE INDEX IF NOT EXISTS pli_identity ON playlist_items(identity)", [])?;
    Ok(())
}

/// Random v4 UUID: for playlists, and for tracks when the user asks for one (see `uuids`).
pub fn new_uuid() -> String {
    let mut b: [u8; 16] = rand::random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn get_setting(c: &Connection, key: &str) -> Option<serde_json::Value> {
    c.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
}

pub fn set_setting(c: &Connection, key: &str, v: &serde_json::Value) -> anyhow::Result<()> {
    c.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, v.to_string()])?;
    Ok(())
}

/// Rebuilds the cached per-identity totals from the event log.
pub fn rebuild_counts(c: &Connection) -> anyhow::Result<()> {
    c.execute_batch(
        r#"
        DELETE FROM counts;
        INSERT INTO counts(identity,total,last_played)
        SELECT identity, SUM(n), MAX(ts) FROM (
          SELECT CASE WHEN COALESCE(NULLIF(p.uuid,''), NULLIF(f.uuid,'')) IS NOT NULL
                      THEN 'u:' || COALESCE(NULLIF(p.uuid,''), f.uuid)
                      ELSE 'f:' || p.file_id END AS identity,
                 1 AS n, p.ts AS ts
          FROM plays p LEFT JOIN files f ON f.id = p.file_id
          UNION ALL
          SELECT identity, delta, NULL FROM adjustments
        ) GROUP BY identity;
        "#,
    )?;
    Ok(())
}

/// SQL fragment producing (identity, month, n, ts) for every play event.
pub const EVENTS_SQL: &str = r#"
  SELECT CASE WHEN COALESCE(NULLIF(p.uuid,''), NULLIF(f.uuid,'')) IS NOT NULL
              THEN 'u:' || COALESCE(NULLIF(p.uuid,''), f.uuid)
              ELSE 'f:' || p.file_id END AS identity,
         p.month AS month, p.day AS day, 1 AS n, p.ts AS ts
  FROM plays p LEFT JOIN files f ON f.id = p.file_id
  UNION ALL
  SELECT identity, month, NULL AS day, delta AS n, NULL AS ts FROM adjustments
"#;

/// Like EVENTS_SQL, but only what was counted on this machine: automatic
/// plays and manual edits, without imported plays (used for exports, so two
/// installations can exchange counts without echoing each other's imports).
pub const LOCAL_EVENTS_SQL: &str = r#"
  SELECT CASE WHEN COALESCE(NULLIF(p.uuid,''), NULLIF(f.uuid,'')) IS NOT NULL
              THEN 'u:' || COALESCE(NULLIF(p.uuid,''), f.uuid)
              ELSE 'f:' || p.file_id END AS identity,
         p.month AS month, p.day AS day, 1 AS n, p.ts AS ts
  FROM plays p LEFT JOIN files f ON f.id = p.file_id
  UNION ALL
  SELECT identity, month, NULL AS day, delta AS n, NULL AS ts FROM adjustments WHERE kind <> 'import'
"#;

/// SQL expression computing a play's identity (alias p = plays, f = files).
pub const PLAY_IDENTITY_SQL: &str =
    "(CASE WHEN COALESCE(NULLIF(p.uuid,''), NULLIF(f.uuid,'')) IS NOT NULL THEN 'u:' || COALESCE(NULLIF(p.uuid,''), f.uuid) ELSE 'f:' || p.file_id END)";

/// Representative file for each identity (for artist/genre/duration lookups).
pub const IDENTITY_FILE_SQL: &str = "SELECT identity, MIN(id) AS file_id FROM files GROUP BY identity";

#[cfg(test)]
mod tests {
    use super::*;

    /// The playlist tables as every released version created them.
    #[test]
    fn upgrades_playlists_of_an_existing_library() {
        let dir = std::env::temp_dir().join(format!("mothtune-upgrade-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let c = open(&dir.join("library.db")).unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c.execute_batch(
            "DROP TABLE playlists; DROP TABLE playlist_items; DROP TABLE import_playlist_backup;
             CREATE TABLE playlists(id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, rule_json TEXT,
               position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
             CREATE TABLE playlist_items(id INTEGER PRIMARY KEY, playlist_id INTEGER NOT NULL, pos INTEGER NOT NULL, file_id INTEGER NOT NULL);
             CREATE INDEX pli ON playlist_items(playlist_id, pos);
             INSERT INTO files(id,root_id,path,folder,filename,sort_key,uuid,identity) VALUES
               (1,1,'/a','/','a','a','X1','u:X1'),(2,1,'/b','/','b','b',NULL,'f:2');
             INSERT INTO playlists(id,name,kind,created_at) VALUES(5,'p','static',100);
             INSERT INTO playlist_items(playlist_id,pos,file_id) VALUES(5,1,1),(5,0,2),(5,2,1),(5,3,99);",
        )
        .unwrap();
        init(&c).unwrap();
        init(&c).unwrap(); // and again on the next start
        let e: Vec<String> = crate::playlists::entries(&c, 5).unwrap().into_iter().map(|e| e.identity).collect();
        assert_eq!(e, ["f:2", "u:X1", "u:X1"]);
        let (u, at): (String, i64) = c.query_row("SELECT uuid, updated_at FROM playlists", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((u.len(), at), (36, 100_000));
        assert!(dir.join("snapshots/before-playlist-upgrade.db").exists());
        crate::playlists::add(&c, 5, &crate::playlists::entries_for_files(&c, &[2]), None).unwrap();
    }
}
