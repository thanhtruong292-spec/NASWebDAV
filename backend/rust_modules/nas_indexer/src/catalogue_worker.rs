use crate::diacritics::remove_diacritics;
use crate::dir_scanner::{guess_mime_fast, IndexedFileEntry};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize)]
pub struct CataloguePassRequest {
    pub db_path: String,
    pub root: String,
    #[serde(default)]
    pub storage_boundary: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub token: String,
    #[serde(default = "default_lease_secs")]
    pub lease_seconds: i64,
}

fn default_lease_secs() -> i64 {
    3600
}

#[derive(Debug, Serialize)]
pub struct CataloguePassResult {
    pub index_ready: bool,
    pub index_generation: i64,
    pub index_incomplete_reason: String,
    pub checked_dirs: usize,
    pub enumerated_dirs: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work_state: Option<String>,
}

fn now_epoch_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

#[cfg(unix)]
pub fn stamp_from_metadata(meta: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    let mtime = (meta.mtime() as f64) + 1e-9 * (meta.mtime_nsec() as f64);
    let ctime = (meta.ctime() as f64) + 1e-9 * (meta.ctime_nsec() as f64);
    format!("{}:{}:{:?}:{:?}", meta.dev(), meta.ino(), mtime, ctime)
}

#[cfg(not(unix))]
pub fn stamp_from_metadata(meta: &fs::Metadata) -> String {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    let ctime = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or(mtime);
    format!("0:0:{:?}:{:?}", mtime, ctime)
}

pub fn directory_stamp(path: &Path) -> io::Result<String> {
    let meta = fs::metadata(path)?;
    Ok(stamp_from_metadata(&meta))
}

#[cfg(unix)]
fn is_mount_point(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let lmeta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return false,
    };
    if lmeta.file_type().is_symlink() {
        return false;
    }
    let parent = match path.parent() {
        Some(p) if p != path && !p.as_os_str().is_empty() => p,
        _ => return true,
    };
    let pmeta = match fs::metadata(parent) {
        Ok(m) => m,
        Err(_) => return false,
    };
    lmeta.dev() != pmeta.dev() || lmeta.ino() == pmeta.ino()
}

#[cfg(not(unix))]
fn is_mount_point(path: &Path) -> bool {
    match path.parent() {
        Some(p) => p == path || p.as_os_str().is_empty(),
        None => true,
    }
}

pub(crate) fn canonicalize_clean(path: &Path) -> io::Result<PathBuf> {
    let canon = fs::canonicalize(path)?;
    #[cfg(windows)]
    {
        let s = canon.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(canon)
}

pub fn compute_storage_boundary(path: &Path) -> String {
    let mut candidate = match canonicalize_clean(path) {
        Ok(c) => c,
        Err(_) => return String::new(),
    };
    loop {
        let parent = match candidate.parent() {
            Some(p) if p != candidate && !p.as_os_str().is_empty() => p.to_path_buf(),
            _ => return String::new(), // never expand to filesystem root
        };
        if is_mount_point(&candidate) {
            return candidate.to_string_lossy().into_owned();
        }
        candidate = parent;
    }
}

fn path_within(child: &Path, base: &Path) -> bool {
    if base.as_os_str().is_empty() {
        return false;
    }
    #[cfg(windows)]
    {
        let c = child.to_string_lossy().to_lowercase();
        let b = base.to_string_lossy().to_lowercase();
        let sep = std::path::MAIN_SEPARATOR;
        c == b || c.starts_with(&format!("{}{}", b.trim_end_matches(sep), sep))
    }
    #[cfg(not(windows))]
    {
        child == base || child.starts_with(base)
    }
}

/// Exact Rust port of `_index_resolve_directory(path, root, storage_boundary)`.
pub fn resolve_directory(path: &Path, root_canon: &Path, storage_boundary: &str) -> Option<PathBuf> {
    let resolved = canonicalize_clean(path).ok()?;
    let boundary_path = Path::new(storage_boundary);
    let in_root = path_within(&resolved, root_canon);
    let in_boundary = !storage_boundary.is_empty() && path_within(&resolved, boundary_path);
    if !in_root && !in_boundary {
        return None;
    }
    let scope = if in_root { root_canon } else { boundary_path };
    let rel = resolved.strip_prefix(scope).ok()?;
    for comp in rel.components() {
        match comp {
            Component::CurDir => continue,
            Component::Normal(os) => {
                let s = os.to_str()?;
                if s != "." && (s.starts_with('.') || s == "@eaDir" || s == "#recycle") {
                    return None;
                }
            }
            _ => return None,
        }
    }
    if compute_storage_boundary(&resolved) != storage_boundary {
        return None;
    }
    if resolved == path {
        return Some(resolved);
    }
    // Keep logical public aliases, but do not return to any resolved ancestor.
    let mut parent_opt = path.parent();
    while let Some(parent) = parent_opt {
        if !path_within(parent, root_canon) {
            break;
        }
        if let Ok(parent_canon) = canonicalize_clean(parent) {
            if path_within(&parent_canon, &resolved) && path_within(&resolved, &parent_canon) {
                return None;
            }
        }
        if path_within(parent, root_canon) && path_within(root_canon, parent) {
            break;
        }
        parent_opt = parent.parent();
    }
    Some(resolved)
}

fn bump_catalogue_revision_tx(tx: &rusqlite::Transaction<'_>, now: f64) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE index_state SET catalogue_revision=catalogue_revision+1 WHERE id=1",
        [],
    )?;
    let has_jobs: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='nas_work_jobs')",
        [],
        |r| r.get(0),
    )?;
    if has_jobs {
        tx.execute(
            "UPDATE nas_work_jobs SET state='queued',cursor='',completed=0,total=0,\
             revision=revision+1,requested_at=?1,updated_at=?1,error='catalogue_changed' \
             WHERE name IN ('duplicates','fingerprint','hash') AND state='complete'",
            params![now],
        )?;
    }
    Ok(())
}

fn checkpoint_index_lease_tx(
    conn: &mut Connection,
    root: &str,
    owner: &str,
    token: &str,
    lease_seconds: i64,
    rel: &str,
    checked: usize,
    allowed: bool,
    now: f64,
) -> Result<bool, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let directory_total: i64 = tx
        .query_row("SELECT COUNT(*) FROM index_directories", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let total = directory_total.max(0) as usize;
    let completed = checked.min(total);

    if !allowed {
        tx.execute(
            "UPDATE index_state SET ready=0,incomplete_reason='nas_busy' WHERE id=1 AND root=?1",
            params![root],
        )
        .map_err(|e| e.to_string())?;
    }

    let lease_row: Option<f64> = tx
        .query_row(
            "SELECT expires_at FROM nas_work_lease WHERE id=1 AND name='index' AND owner=?1 AND token=?2",
            params![owner, token],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    match lease_row {
        Some(expires_at) if expires_at > now => {}
        _ => return Err("index_work_lease_lost".to_string()),
    }

    let state = if allowed { "running" } else { "paused" };
    let err_str = if allowed { "" } else { "nas_busy" };
    tx.execute(
        "UPDATE nas_work_jobs SET state=?1,cursor=?2,completed=?3,total=?4,updated_at=?5,error=?6 WHERE name='index'",
        params![state, rel, completed as i64, total as i64, now, err_str],
    )
    .map_err(|e| e.to_string())?;

    if allowed {
        tx.execute(
            "UPDATE nas_work_lease SET expires_at=?1,updated_at=?2 WHERE id=1 AND name='index' AND owner=?3 AND token=?4",
            params![now + (lease_seconds as f64), now, owner, token],
        )
        .map_err(|e| e.to_string())?;
    } else {
        tx.execute(
            "DELETE FROM nas_work_lease WHERE id=1 AND name='index' AND owner=?1 AND token=?2",
            params![owner, token],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(allowed)
}

fn ask_host_gate<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    conn: &mut Connection,
    req: &CataloguePassRequest,
    rel: &str,
    checked: usize,
    enumerated: usize,
) -> Result<bool, String> {
    if req.owner.is_empty() || req.token.is_empty() {
        return Ok(true);
    }
    let msg = serde_json::json!({
        "event": "gate",
        "rel": rel,
        "checked": checked,
        "enumerated": enumerated,
    });
    serde_json::to_writer(&mut *writer, &msg).map_err(|e| e.to_string())?;
    writer.write_all(b"\n").map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;

    let mut line = String::new();
    let n = reader.read_line(&mut line).map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("host_pipe_closed".to_string());
    }
    let parts: Vec<&str> = line.trim().split_whitespace().collect();
    let allowed = parts.first().copied() == Some("1");
    let now = parts
        .get(1)
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or_else(now_epoch_secs);

    checkpoint_index_lease_tx(
        conn,
        &req.root,
        &req.owner,
        &req.token,
        req.lease_seconds,
        rel,
        checked,
        allowed,
        now,
    )
}

fn join_rel_path(root: &Path, rel: &str) -> PathBuf {
    let trimmed = rel.trim_end_matches('/');
    if trimmed.is_empty() {
        return root.to_path_buf();
    }
    let mut out = root.to_path_buf();
    for seg in trimmed.split('/') {
        out.push(seg);
    }
    out
}

fn reconcile_directory_on_conn(
    conn: &mut Connection,
    root: &str,
    parent: &str,
    generation: i64,
    saved_stamp: &Option<String>,
    stamp: &str,
    complete: bool,
    entries: &[IndexedFileEntry],
    children: &[String],
    now: f64,
) -> rusqlite::Result<bool> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM index_directories d JOIN index_state s ON s.id=1 \
         WHERE d.path=?1 AND d.stamp IS ?2 AND s.root=?3 AND s.generation=?4)",
        params![parent, saved_stamp, root, generation],
        |row| row.get(0),
    )?;
    if !current {
        return Ok(false);
    }
    tx.execute("DELETE FROM incoming", [])?;
    {
        let mut insert = tx.prepare_cached("INSERT INTO incoming VALUES (?1,?2,?3,?4,?5,?6,?7,?8)")?;
        for (path, name, norm, is_dir, size, mtime, mime, owner) in entries {
            insert.execute(params![path, name, norm, is_dir, *size as i64, mtime, mime, owner])?;
        }
    }
    let removed_dirs: Vec<String> = {
        let mut query = tx.prepare_cached(
            "SELECT path FROM file_index f WHERE parent=?1 AND is_dir=1 \
             AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.path=f.path)",
        )?;
        let rows = query.query_map(params![parent], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut changes = 0usize;
    for path in removed_dirs {
        let end = format!("{}0", path.trim_end_matches('/'));
        changes += tx.execute("DELETE FROM file_index WHERE path>=?1 AND path<?2", params![path, end])?;
        tx.execute("DELETE FROM index_directories WHERE path>=?1 AND path<?2", params![path, end])?;
    }
    changes += tx.execute(
        "DELETE FROM file_index WHERE parent=?1 AND \
         NOT EXISTS (SELECT 1 FROM incoming i WHERE i.path=file_index.path)",
        params![parent],
    )?;
    changes += tx.execute(
        "INSERT OR REPLACE INTO file_index(path,name,norm_name,is_dir,size,mtime,mime,parent) \
         SELECT i.path,i.name,i.norm_name,i.is_dir,i.size,i.mtime,i.mime,i.parent FROM incoming i \
         WHERE NOT EXISTS(SELECT 1 FROM file_index f WHERE f.path=i.path AND f.name IS i.name \
           AND f.norm_name IS i.norm_name AND f.is_dir IS i.is_dir AND f.size IS i.size \
           AND f.mtime IS i.mtime AND f.mime IS i.mime AND f.parent IS i.parent)",
        [],
    )?;
    {
        let mut ins_dir = tx.prepare_cached("INSERT OR IGNORE INTO index_directories(path) VALUES (?1)")?;
        for child in children {
            ins_dir.execute(params![child])?;
        }
    }
    tx.execute(
        "UPDATE index_directories SET stamp=?1,complete=?2 WHERE path=?3",
        params![stamp, complete as i64, parent],
    )?;
    if changes != 0 {
        bump_catalogue_revision_tx(&tx, now)?;
    }
    tx.commit()?;
    Ok(true)
}

/// Run a complete, checkpointed file catalogue reconciliation pass in a single isolated Rust worker.
pub fn run_catalogue_pass_stdio() -> Result<(), String> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = io::BufWriter::new(stdout.lock());

    let mut init_line = String::new();
    if reader.read_line(&mut init_line).map_err(|e| e.to_string())? == 0 {
        return Err("missing_catalogue_pass_request".to_string());
    }
    let req: CataloguePassRequest = serde_json::from_str(init_line.trim())
        .map_err(|e| format!("invalid_catalogue_pass_request: {}", e))?;

    let res = execute_catalogue_pass(&req, &mut reader, &mut writer)?;
    let done_msg = serde_json::json!({
        "event": "result",
        "data": res,
    });
    serde_json::to_writer(&mut writer, &done_msg).map_err(|e| e.to_string())?;
    writer.write_all(b"\n").map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn execute_catalogue_pass<R: BufRead, W: Write>(
    req: &CataloguePassRequest,
    reader: &mut R,
    writer: &mut W,
) -> Result<CataloguePassResult, String> {
    let root_canon = canonicalize_clean(Path::new(&req.root))
        .map_err(|_| "Invalid WebDAV index root".to_string())?;
    if root_canon.parent().map(|p| p == root_canon || p.as_os_str().is_empty()).unwrap_or(true)
        || !root_canon.is_dir()
    {
        return Err("Invalid WebDAV index root".to_string());
    }
    let root_str = &req.root;
    let storage_boundary = &req.storage_boundary;

    let mut conn = Connection::open(&req.db_path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(30)).map_err(|e| e.to_string())?;

    let (generation, built, had_state) = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let state: Option<(String, i64, i64)> = tx
            .query_row(
                "SELECT root, generation, built FROM index_state WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let mut gen_val = state.as_ref().map(|s| s.1).unwrap_or(1);
        let mut built_val = state.as_ref().map(|s| s.2 != 0).unwrap_or(false);
        if let Some((ref prev_root, _, _)) = state {
            if prev_root != root_str {
                gen_val += 1;
                built_val = false;
                tx.execute("DELETE FROM file_index", []).map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM index_directories", []).map_err(|e| e.to_string())?;
                bump_catalogue_revision_tx(&tx, now_epoch_secs()).map_err(|e| e.to_string())?;
            }
        }
        if state.is_some() {
            tx.execute(
                "UPDATE index_state SET root=?1, generation=?2, ready=0, incomplete_reason='scan_pending', built=?3, scanned_at=0 WHERE id=1",
                params![root_str, gen_val, built_val as i64],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "INSERT INTO index_state (id,root,generation,ready,incomplete_reason,built) VALUES (1, ?1, ?2, 0, 'scan_pending', ?3)",
                params![root_str, gen_val, built_val as i64],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute("INSERT OR IGNORE INTO index_directories (path) VALUES ('')", [])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        (gen_val, built_val, state.is_some())
    };

    // Bounded legacy parent recovery (`parent IS NULL`)
    loop {
        let orphan_paths: Vec<String> = {
            let mut st = conn
                .prepare("SELECT path FROM file_index WHERE parent IS NULL LIMIT 1000")
                .map_err(|e| e.to_string())?;
            let rows = st
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
        };
        if orphan_paths.is_empty() {
            break;
        }
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        {
            let mut upd = tx
                .prepare_cached("UPDATE file_index SET parent=?1 WHERE path=?2")
                .map_err(|e| e.to_string())?;
            for p in &orphan_paths {
                let bare = p.trim_end_matches('/');
                let parent = match bare.rsplit_once('/') {
                    Some((pfx, _)) => format!("{}/", pfx),
                    None => String::new(),
                };
                upd.execute(params![parent, p]).map_err(|e| e.to_string())?;
            }
        }
        bump_catalogue_revision_tx(&tx, now_epoch_secs()).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }

    if !had_state {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR IGNORE INTO index_directories (path) SELECT path FROM file_index WHERE is_dir=1",
            [],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }

    conn.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS incoming(\
         path TEXT PRIMARY KEY, name TEXT, norm_name TEXT, \
         is_dir INTEGER, size INTEGER, mtime INTEGER, mime TEXT, parent TEXT)",
    )
    .map_err(|e| e.to_string())?;

    let mut pending: VecDeque<String> = {
        let mut st = conn
            .prepare("SELECT path FROM index_directories ORDER BY path")
            .map_err(|e| e.to_string())?;
        let rows = st
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<VecDeque<_>>>()
            .map_err(|e| e.to_string())?
    };

    let mut visited: HashSet<String> = HashSet::with_capacity(pending.len() + 64);
    let mut checked: usize = 0;
    let mut enumerated: usize = 0;

    while let Some(rel) = pending.pop_front() {
        if !visited.insert(rel.clone()) {
            continue;
        }
        let saved: Option<(Option<String>, i64)> = {
            let mut st = conn
                .prepare_cached("SELECT stamp, complete FROM index_directories WHERE path=?1")
                .map_err(|e| e.to_string())?;
            st.query_row(params![rel], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()
                .map_err(|e| e.to_string())?
        };
        let (saved_stamp, _saved_complete) = match saved {
            Some(s) => s,
            None => continue, // pruned by an earlier parent directory reconciliation
        };

        let dir_path = join_rel_path(&root_canon, &rel);
        checked += 1;
        if !req.owner.is_empty() && checked % 25 == 0 {
            if !ask_host_gate(reader, writer, &mut conn, req, &rel, checked, enumerated)? {
                return Ok(CataloguePassResult {
                    index_ready: false,
                    index_generation: generation,
                    index_incomplete_reason: "nas_busy".to_string(),
                    checked_dirs: checked,
                    enumerated_dirs: enumerated,
                    work_state: Some("paused".to_string()),
                });
            }
        }

        enum DirOutcome {
            Unchanged,
            Enumerated {
                before_stamp: String,
                complete: bool,
                entries: Vec<IndexedFileEntry>,
                children: Vec<String>,
            },
            PausedByGate,
            MissingDir,
            Incomplete(String),
        }

        let outcome = (|| -> Result<DirOutcome, String> {
            if rel.starts_with('/') || rel.starts_with('\\') || rel.split('/').any(|p| p == "..") {
                return Ok(DirOutcome::Incomplete("Unsafe directory path".to_string()));
            }
            let lmeta = match fs::symlink_metadata(&dir_path) {
                Ok(m) => m,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(DirOutcome::MissingDir),
                Err(e) => return Ok(DirOutcome::Incomplete(e.to_string())),
            };
            let is_link = lmeta.file_type().is_symlink();
            let before = if !is_link {
                let st_str = stamp_from_metadata(&lmeta);
                if saved_stamp.as_deref() == Some(st_str.as_str()) {
                    return Ok(DirOutcome::Unchanged);
                }
                st_str
            } else {
                match directory_stamp(&dir_path) {
                    Ok(s) => s,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(DirOutcome::MissingDir),
                    Err(e) => return Ok(DirOutcome::Incomplete(e.to_string())),
                }
            };

            if resolve_directory(&dir_path, &root_canon, storage_boundary).is_none() {
                return Ok(DirOutcome::Incomplete(
                    "Excluded directory boundary or ancestor cycle".to_string(),
                ));
            }
            if saved_stamp.as_deref() == Some(before.as_str()) {
                return Ok(DirOutcome::Unchanged);
            }

            let rd = match fs::read_dir(&dir_path) {
                Ok(r) => r,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(DirOutcome::MissingDir),
                Err(e) => return Ok(DirOutcome::Incomplete(e.to_string())),
            };

            let mut entries: Vec<IndexedFileEntry> = Vec::new();
            let mut children: Vec<String> = Vec::new();
            let mut complete = true;

            for (offset, item_res) in rd.enumerate() {
                if !req.owner.is_empty() && offset > 0 && offset % 1024 == 0 {
                    if !ask_host_gate(reader, writer, &mut conn, req, &rel, checked, enumerated)? {
                        return Ok(DirOutcome::PausedByGate);
                    }
                }
                let entry = match item_res {
                    Ok(e) => e,
                    Err(e) => return Ok(DirOutcome::Incomplete(e.to_string())),
                };
                let os_name = entry.file_name();
                let name = match os_name.to_str() {
                    Some(s) => s,
                    None => {
                        complete = false;
                        continue;
                    }
                };
                if name.starts_with('.') || name == "@eaDir" || name == "#recycle" {
                    continue;
                }
                let full = dir_path.join(name);
                let mut st = match fs::symlink_metadata(&full) {
                    Ok(m) => m,
                    Err(e) => return Ok(DirOutcome::Incomplete(e.to_string())),
                };
                if st.file_type().is_symlink() {
                    let target_meta = match fs::metadata(&full) {
                        Ok(m) if m.is_dir() => m,
                        _ => {
                            complete = false;
                            continue;
                        }
                    };
                    if resolve_directory(&full, &root_canon, storage_boundary).is_none() {
                        complete = false;
                        continue;
                    }
                    st = target_meta;
                }
                let is_dir = st.is_dir();
                if is_dir && resolve_directory(&full, &root_canon, storage_boundary).is_none() {
                    complete = false;
                    continue;
                }
                let child = if is_dir {
                    format!("{}{}/", rel, name)
                } else {
                    format!("{}{}", rel, name)
                };
                let size = if is_dir { 0 } else { st.len() };
                let mtime_ms = st
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| (d.as_secs() as i64) * 1000 + (d.subsec_millis() as i64))
                    .unwrap_or(0);
                let mime = if is_dir {
                    "folder".to_string()
                } else {
                    guess_mime_fast(name).to_string()
                };
                let norm_name = remove_diacritics(&name.to_lowercase());
                entries.push((
                    child.clone(),
                    name.to_string(),
                    norm_name,
                    if is_dir { 1 } else { 0 },
                    size,
                    mtime_ms,
                    mime,
                    rel.clone(),
                ));
                if is_dir {
                    children.push(child);
                }
            }

            let after = match directory_stamp(&dir_path) {
                Ok(s) => s,
                Err(e) => return Ok(DirOutcome::Incomplete(e.to_string())),
            };
            if before != after {
                return Ok(DirOutcome::Incomplete(
                    "Directory changed during enumeration".to_string(),
                ));
            }

            Ok(DirOutcome::Enumerated {
                before_stamp: before,
                complete,
                entries,
                children,
            })
        })()?;

        match outcome {
            DirOutcome::Unchanged => {}
            DirOutcome::PausedByGate => {
                return Ok(CataloguePassResult {
                    index_ready: false,
                    index_generation: generation,
                    index_incomplete_reason: "nas_busy".to_string(),
                    checked_dirs: checked,
                    enumerated_dirs: enumerated,
                    work_state: Some("paused".to_string()),
                });
            }
            DirOutcome::Enumerated {
                before_stamp,
                complete,
                entries,
                children,
            } => {
                enumerated += 1;
                let applied = reconcile_directory_on_conn(
                    &mut conn,
                    root_str,
                    &rel,
                    generation,
                    &saved_stamp,
                    &before_stamp,
                    complete,
                    &entries,
                    &children,
                    now_epoch_secs(),
                )
                .map_err(|e| e.to_string())?;
                if applied {
                    for child in children {
                        if !visited.contains(&child) {
                            pending.push_back(child);
                        }
                    }
                }
                // Gentle 1ms pacing only when real directory I/O + SQLite write occurred
                thread::sleep(Duration::from_millis(1));
            }
            DirOutcome::MissingDir => {
                if !rel.is_empty() && root_canon.is_dir() {
                    let tx = conn
                        .transaction_with_behavior(TransactionBehavior::Immediate)
                        .map_err(|e| e.to_string())?;
                    let end = format!("{}0", rel.trim_end_matches('/'));
                    tx.execute("DELETE FROM file_index WHERE path>=?1 AND path<?2", params![rel, end])
                        .map_err(|e| e.to_string())?;
                    tx.execute(
                        "DELETE FROM index_directories WHERE path>=?1 AND path<?2",
                        params![rel, end],
                    )
                    .map_err(|e| e.to_string())?;
                    tx.execute("DELETE FROM index_directories WHERE path=?1", params![rel])
                        .map_err(|e| e.to_string())?;
                    bump_catalogue_revision_tx(&tx, now_epoch_secs()).map_err(|e| e.to_string())?;
                    tx.commit().map_err(|e| e.to_string())?;
                } else {
                    conn.execute(
                        "UPDATE index_directories SET stamp=NULL, complete=0 WHERE path=?1",
                        params![rel],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            DirOutcome::Incomplete(_reason) => {
                conn.execute(
                    "UPDATE index_directories SET stamp=NULL, complete=0 WHERE path=?1",
                    params![rel],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }

    let (ready, gen_final, incomplete_reason) = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let incomplete: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM index_directories WHERE complete=0 OR stamp IS NULL",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let unread: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM index_directories WHERE stamp IS NULL",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let reason = if incomplete > 0 {
            "unreadable_or_symlink_scope"
        } else {
            ""
        };
        let ready_bool = incomplete == 0;
        let built_final = built || unread == 0;
        tx.execute(
            "UPDATE index_state SET ready=?1, incomplete_reason=?2, scanned_at=?3, built=?4 WHERE id=1",
            params![
                ready_bool as i64,
                reason,
                now_epoch_secs(),
                built_final as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        let state_row: (i64, i64, String) = tx
            .query_row(
                "SELECT generation, ready, COALESCE(incomplete_reason, '') FROM index_state WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        (state_row.1 != 0, state_row.0, state_row.2)
    };

    Ok(CataloguePassResult {
        index_ready: ready,
        index_generation: gen_final,
        index_incomplete_reason: incomplete_reason,
        checked_dirs: checked,
        enumerated_dirs: enumerated,
        work_state: None,
    })
}
