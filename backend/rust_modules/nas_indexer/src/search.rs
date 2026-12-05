use crate::catalogue_worker::{canonicalize_clean, compute_storage_boundary, resolve_directory};
use crate::diacritics::remove_diacritics;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
#[cfg(unix)]
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '%' => out.push_str("\\%"),
            '_' => out.push_str("\\_"),
            other => out.push(other),
        }
    }
    out
}

fn format_fts5_phrase(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        if c == '"' {
            out.push_str("\"\"");
        } else {
            out.push(c);
        }
    }
    out.push('"');
    out
}

pub fn fts_db_path(db_path: &str) -> String {
    format!("{}.fts.db", db_path)
}

pub type SearchRow = (String, String, i64, i64, i64, String);

// Retain only a small burst of repeated requests from simultaneous clients.
const CACHE_ENTRIES: usize = 16;
const CACHE_TTL: Duration = Duration::from_secs(3);

#[derive(PartialEq)]
struct SearchKey {
    file_id: Option<(u64, u64)>,
    db_path: String,
    generation: i64,
    revision: i64,
    query: String,
    root: String,
    limit: i64,
}

static SEARCH_CACHE: Mutex<VecDeque<(SearchKey, Instant, Vec<SearchRow>)>> =
    Mutex::new(VecDeque::new());

fn cached_rows(key: &SearchKey) -> Option<Vec<SearchRow>> {
    let mut cache = SEARCH_CACHE.lock().ok()?;
    cache.retain(|(_, created, _)| created.elapsed() < CACHE_TTL);
    cache.iter().find(|(existing, _, _)| existing == key)
        .map(|(_, _, rows)| rows.clone())
}

fn remember_rows(key: Option<SearchKey>, rows: &[SearchRow]) {
    let Some(key) = key else { return };
    if rows.iter().map(|row| row.0.len() + row.1.len() + row.5.len()).sum::<usize>() > 512 * 1024 {
        return;
    }
    if let Ok(mut cache) = SEARCH_CACHE.lock() {
        cache.retain(|(existing, created, _)| existing != &key && created.elapsed() < CACHE_TTL);
        if cache.len() >= CACHE_ENTRIES {
            cache.pop_front();
        }
        cache.push_back((key, Instant::now(), rows.to_vec()));
    }
}

fn read_index_state_version(conn: &Connection) -> (i64, i64) {
    conn.query_row(
        "SELECT generation, catalogue_revision FROM index_state WHERE id=1",
        [],
        |r| Ok((r.get::<_, i64>(0).unwrap_or(0), r.get::<_, i64>(1).unwrap_or(0))),
    )
    .unwrap_or((0, 0))
}

fn cleanup_stale_fts_temps(final_path: &str, current_pid: u32) {
    let fts_path = Path::new(final_path);
    let Some(parent) = fts_path.parent() else { return };
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    let Some(base_name) = fts_path.file_name().and_then(|n| n.to_str()) else { return };
    let tmp_prefix = format!("{}.tmp.", base_name);
    let own_tmp = format!("{}{}", tmp_prefix, current_pid);
    let Ok(entries) = fs::read_dir(parent) else { return };
    for entry_res in entries {
        let Ok(entry) = entry_res else { continue };
        let fname = entry.file_name();
        let Some(name_str) = fname.to_str() else { continue };
        if !name_str.starts_with(&tmp_prefix) {
            continue;
        }
        if name_str == own_tmp {
            let _ = fs::remove_file(entry.path());
            continue;
        }
        let is_stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mtime| mtime.elapsed().ok())
            .map(|age| age >= Duration::from_secs(3600))
            .unwrap_or(false);
        if is_stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn fts_sidecar_up_to_date(final_path: &str, generation: i64, revision: i64) -> Option<usize> {
    if (generation <= 0 && revision <= 0) || !Path::new(final_path).is_file() {
        return None;
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(final_path, flags).ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(2000));
    let has_fts_table: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='file_fts'",
            [],
            |r| r.get(0),
        )
        .ok()?;
    if has_fts_table <= 0 {
        return None;
    }
    let (fts_gen, fts_rev, row_count): (i64, i64, i64) = conn
        .query_row(
            "SELECT generation, catalogue_revision, row_count FROM fts_meta WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()?;
    if fts_gen == generation && fts_rev == revision && row_count >= 0 {
        Some(row_count as usize)
    } else {
        None
    }
}

/// Xây dựng sidecar FTS5 trigram index (<db_path>.fts.db) bằng SQLite 3.45 bundled trong Rust.
/// Không chạm vào schema của nas_index.db nên 100% tương thích Python 3.5.3 (SQLite 3.16.2).
/// Idempotent: Nếu sidecar hiện tại đã khớp `(generation, catalogue_revision)`, trả về ngay
/// số dòng hiện có mà không quét lại 400k dòng hay ghi lại 80MB xuống HDD.
pub fn build_fts_index(db_path: &str) -> Result<usize, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let src_conn = Connection::open_with_flags(db_path, flags)
        .map_err(|e| format!("Failed to open source DB: {}", e))?;
    let _ = src_conn.busy_timeout(Duration::from_millis(5000));

    let (generation, revision) = read_index_state_version(&src_conn);

    let final_path = fts_db_path(db_path);
    let pid = std::process::id();
    cleanup_stale_fts_temps(&final_path, pid);

    if let Some(existing_count) = fts_sidecar_up_to_date(&final_path, generation, revision) {
        return Ok(existing_count);
    }

    let tmp_path = format!("{}.tmp.{}", final_path, pid);
    if Path::new(&tmp_path).exists() {
        let _ = fs::remove_file(&tmp_path);
    }

    let build_res = (|| -> Result<usize, String> {
        let mut fts_conn = Connection::open(&tmp_path)
            .map_err(|e| format!("Failed to create FTS DB: {}", e))?;

        fts_conn
            .execute_batch(
                "PRAGMA journal_mode=OFF;
                 PRAGMA synchronous=OFF;
                 PRAGMA temp_store=MEMORY;
                 PRAGMA cache_size=-16000;
                 CREATE TABLE fts_meta (
                     id INTEGER PRIMARY KEY,
                     generation INTEGER NOT NULL,
                     catalogue_revision INTEGER NOT NULL,
                     row_count INTEGER NOT NULL
                 );
                 CREATE VIRTUAL TABLE file_fts USING fts5(
                     norm_name,
                     tokenize='trigram'
                 );",
            )
            .map_err(|e| format!("Failed to init FTS5 schema: {}", e))?;

        let tx = fts_conn
            .transaction()
            .map_err(|e| format!("Begin FTS tx failed: {}", e))?;

        let mut src_stmt = src_conn
            .prepare("SELECT rowid, norm_name FROM file_index")
            .map_err(|e| format!("Prepare source read failed: {}", e))?;
        let mut ins_stmt = tx
            .prepare("INSERT INTO file_fts(rowid, norm_name) VALUES (?1, ?2)")
            .map_err(|e| format!("Prepare FTS insert failed: {}", e))?;

        let mut rows = src_stmt
            .query([])
            .map_err(|e| format!("Query source rows failed: {}", e))?;

        let mut count: usize = 0;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let rowid: i64 = row.get(0).map_err(|e| e.to_string())?;
            let norm_name: String = row.get::<_, String>(1).unwrap_or_default();
            ins_stmt
                .execute(params![rowid, norm_name])
                .map_err(|e| format!("Insert FTS row failed: {}", e))?;
            count += 1;
        }
        drop(ins_stmt);

        tx.execute(
            "INSERT INTO fts_meta(id, generation, catalogue_revision, row_count) VALUES (1, ?1, ?2, ?3)",
            params![generation, revision, count as i64],
        )
        .map_err(|e| format!("Insert fts_meta failed: {}", e))?;

        tx.commit()
            .map_err(|e| format!("Commit FTS tx failed: {}", e))?;

        Ok(count)
    })();

    match build_res {
        Ok(count) => {
            if let Err(e) = fs::rename(&tmp_path, &final_path) {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("Atomic rename FTS DB failed: {}", e));
            }
            Ok(count)
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            Err(e)
        }
    }
}

/// Cập nhật nhanh `fts_meta.catalogue_revision` khi `catalogue_revision` chỉ tăng do cập nhật
/// `size`/`mtime` tại chỗ (không thêm/xóa/đổi tên dòng nào trong `file_index`).
pub fn advance_fts_revision(
    db_path: &str,
    generation: i64,
    prev_revision: i64,
    new_revision: i64,
) -> Result<bool, String> {
    if generation <= 0 || prev_revision < 0 || new_revision <= 0 || new_revision <= prev_revision {
        return Ok(false);
    }
    let final_path = fts_db_path(db_path);
    if !Path::new(&final_path).is_file() {
        return Ok(false);
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(&final_path, flags)
        .map_err(|e| format!("Failed to open FTS DB for revision sync: {}", e))?;
    let _ = conn.busy_timeout(Duration::from_millis(200));
    let changed = conn
        .execute(
            "UPDATE fts_meta SET catalogue_revision = ?1 \
             WHERE id = 1 AND generation = ?2 AND catalogue_revision = ?3",
            params![new_revision, generation, prev_revision],
        )
        .map_err(|e| format!("Failed to advance fts_meta revision: {}", e))?;
    Ok(changed > 0)
}

#[inline]
fn fts_candidate_cap(effective_limit: i64, total_rows: i64) -> usize {
    let lim = (effective_limit.max(1) as usize).min(10_000);
    let min_cap = lim.saturating_mul(2).max(256);
    let n = total_rows.max(0) as usize;
    let crossover = (((lim as f64) * (n as f64) * 0.5).sqrt() as usize).max(min_cap);
    crossover.min(6144)
}

#[inline]
fn contains_sqlite_like_literal(haystack: &str, needle_lower: &str) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    if !haystack.bytes().any(|b| b.is_ascii_uppercase()) {
        haystack.contains(needle_lower)
    } else {
        haystack.to_ascii_lowercase().contains(needle_lower)
    }
}

#[inline]
fn matches_root_scope(path: &str, root_clean: &str) -> bool {
    if root_clean.is_empty() {
        return true;
    }
    path.len() > root_clean.len()
        && path.starts_with(root_clean)
        && path.as_bytes()[root_clean.len()] == b'/'
}

fn try_search_via_fts(
    conn: &Connection,
    norm_query: &str,
    _like_pattern: &str,
    root_clean: &str,
    effective_limit: i64,
) -> Option<Vec<SearchRow>> {
    if norm_query.chars().count() < 3 {
        return None;
    }

    let (src_gen, src_rev) = read_index_state_version(conn);
    if src_gen <= 0 && src_rev <= 0 {
        return None;
    }

    let (fts_gen, fts_rev, fts_row_count): (i64, i64, i64) = conn
        .query_row(
            "SELECT generation, catalogue_revision, row_count FROM fts.fts_meta WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()?;

    // Chỉ dùng FTS5 khi khớp đúng phiên bản catalogue hiện tại
    if (fts_gen, fts_rev) != (src_gen, src_rev) {
        return None;
    }

    let candidate_cap = fts_candidate_cap(effective_limit, fts_row_count);
    let fts_phrase = format_fts5_phrase(norm_query);

    let mut probe_stmt = conn
        .prepare_cached("SELECT rowid FROM fts.file_fts WHERE norm_name MATCH ?1 LIMIT ?2")
        .ok()?;
    let mut probe_rows = probe_stmt
        .query(params![&fts_phrase, (candidate_cap + 1) as i64])
        .ok()?;
    let mut rowids = Vec::with_capacity(candidate_cap.min(256));
    while let Some(r) = probe_rows.next().ok()? {
        rowids.push(r.get::<_, i64>(0).ok()?);
    }
    drop(probe_rows);

    if rowids.is_empty() {
        return Some(Vec::new());
    }
    if rowids.len() > candidate_cap {
        // Từ khóa phổ biến (vd: "jpg", "mp4"): nhường cho idx_file_search_order / PK scan
        // để lấy ngay `effective_limit` mục đầu theo thứ tự sẵn có mà không phải sort hàng trăm nghìn dòng.
        return None;
    }

    let mut point_stmt = conn
        .prepare_cached(
            "SELECT path, name, is_dir, size, mtime, mime, norm_name FROM main.file_index WHERE rowid = ?1",
        )
        .ok()?;

    let mut matched: Vec<(i64, SearchRow)> = Vec::with_capacity(rowids.len().min(effective_limit.max(1) as usize));
    for rid in rowids {
        let row_opt = point_stmt
            .query_row(params![rid], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3).unwrap_or(0),
                    row.get::<_, i64>(4).unwrap_or(0),
                    row.get::<_, String>(5).unwrap_or_default(),
                    row.get::<_, String>(6).unwrap_or_default(),
                ))
            })
            .optional()
            .ok()?;
        let Some((path, name, is_dir, size, mtime, mime, norm_name)) = row_opt else {
            continue;
        };
        if !matches_root_scope(&path, root_clean) {
            continue;
        }
        if !contains_sqlite_like_literal(&norm_name, norm_query) {
            continue;
        }
        matched.push((rid, (path, name, is_dir, size, mtime, mime)));
    }

    let cmp_row = |a: &(i64, SearchRow), b: &(i64, SearchRow)| {
        b.1.2
            .cmp(&a.1.2)
            .then_with(|| a.1.1.as_bytes().cmp(b.1.1.as_bytes()))
            .then_with(|| a.0.cmp(&b.0))
    };

    let limit_usize = effective_limit.max(1) as usize;
    if matched.len() > limit_usize {
        matched.select_nth_unstable_by(limit_usize - 1, cmp_row);
        matched.truncate(limit_usize);
    }
    matched.sort_unstable_by(cmp_row);

    Some(matched.into_iter().map(|(_, r)| r).collect())
}

/// Truy vấn file_index trong SQLite bằng Rust (READ_ONLY + NO_MUTEX).
/// Tự động tận dụng sidecar FTS5 trigram (<db_path>.fts.db) khi đồng bộ phiên bản và query >= 3 ký tự;
/// tự động fallback về truy vấn SQLite LIKE chuẩn khi query < 3 ký tự hoặc FTS chưa sẵn sàng.
#[cfg(unix)]
fn search_file_id(path: &str) -> Option<(u64, u64)> {
    let metadata = fs::metadata(path).ok()?;
    Some((metadata.dev(), metadata.ino()))
}

#[cfg(not(unix))]
fn search_file_id(_path: &str) -> Option<(u64, u64)> {
    None
}

fn open_search_connection(db_path: &str, sidecar: &str) -> Result<(Connection, bool), String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags)
        .map_err(|e| format!("Failed to open DB: {}", e))?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));
    let has_fts = Path::new(sidecar).is_file()
        && conn.execute("ATTACH DATABASE ?1 AS fts", params![sidecar]).is_ok();
    Ok((conn, has_fts))
}

pub fn search_file_index(
    db_path: &str,
    query: &str,
    root_param: &str,
    limit: i64,
) -> Result<Vec<SearchRow>, String> {
    let (conn, has_fts) = open_search_connection(db_path, &fts_db_path(db_path))?;
    search_connected(&conn, has_fts, db_path, search_file_id(db_path), query, root_param, limit)
}

#[cfg(unix)]
struct RpcSearchConnection {
    path: String,
    main: (u64, u64),
    sidecar: Option<(u64, u64)>,
    conn: Connection,
    has_fts: bool,
}

#[cfg(unix)]
thread_local! {
    // Only the separate IPC worker may keep SQLite FDs open between requests.
    static RPC_SEARCH_CONNECTION: RefCell<Option<RpcSearchConnection>> = RefCell::new(None);
}

pub fn search_file_index_rpc(
    db_path: &str,
    query: &str,
    root_param: &str,
    limit: i64,
) -> Result<Vec<SearchRow>, String> {
    with_rpc_read_connection(db_path, |conn, has_fts| {
        search_connected(conn, has_fts, db_path, search_file_id(db_path), query, root_param, limit)
    })
}

pub fn with_rpc_read_connection<T>(
    db_path: &str,
    read: impl FnOnce(&Connection, bool) -> Result<T, String>,
) -> Result<T, String> {
    #[cfg(not(unix))]
    {
        let (conn, has_fts) = open_search_connection(db_path, &fts_db_path(db_path))?;
        read(&conn, has_fts)
    }

    #[cfg(unix)]
    RPC_SEARCH_CONNECTION.with(|slot| {
        let mut slot = slot.borrow_mut();
        let main = search_file_id(db_path).ok_or_else(|| "Search database is unavailable".to_string())?;
        let fts_path = fts_db_path(db_path);
        let sidecar = search_file_id(&fts_path);
        let reuse = slot.as_ref().map_or(false, |saved| {
            saved.path == db_path && saved.main == main && saved.sidecar == sidecar
                && (sidecar.is_none() || saved.has_fts)
        });
        if !reuse {
            *slot = None;
            let (conn, has_fts) = open_search_connection(db_path, &fts_path)?;
            *slot = Some(RpcSearchConnection {
                path: db_path.to_owned(), main, sidecar, conn, has_fts,
            });
        }
        let saved = slot
            .as_ref()
            .ok_or_else(|| "Search connection unavailable".to_string())?;
        read(&saved.conn, saved.has_fts)
    })
}

fn search_connected(
    conn: &Connection,
    has_fts: bool,
    db_path: &str,
    file_id: Option<(u64, u64)>,
    query: &str,
    root_param: &str,
    limit: i64,
) -> Result<Vec<SearchRow>, String> {
    let norm_query = remove_diacritics(&query.to_lowercase());
    let like_pattern = format!("%{}%", escape_like(&norm_query));
    let effective_limit = if limit > 0 { limit } else { 300 };
    let root_clean = root_param.trim_matches('/');
    // Pin the read snapshot so a concurrent index update cannot poison the cache.
    let transaction = conn.unchecked_transaction()
        .map_err(|e| format!("Could not start search snapshot: {}", e))?;
    let conn = &*transaction;
    let (generation, revision) = read_index_state_version(conn);
    let cache_key = if generation > 0 && revision > 0 && effective_limit <= 300
        && db_path.len() <= 4096 && norm_query.len() <= 256 && root_clean.len() <= 2048
    {
        Some(SearchKey {
            file_id, db_path: db_path.to_owned(), generation, revision,
            query: norm_query.clone(), root: root_clean.to_owned(), limit: effective_limit,
        })
    } else {
        None
    };
    if let Some(rows) = cache_key.as_ref().and_then(cached_rows) {
        return Ok(rows);
    }

    if has_fts {
        if let Some(fts_rows) = try_search_via_fts(conn, &norm_query, &like_pattern,
                                                   root_clean, effective_limit) {
            remember_rows(cache_key, &fts_rows);
            return Ok(fts_rows);
        }
    }

    // Fallback path: standard SQLite LIKE
    let mut results = Vec::new();
    if !root_clean.is_empty() {
        let lower_bound = format!("{}/", root_clean);
        let upper_bound = format!("{}0", root_clean);
        let mut stmt = conn
            .prepare_cached(
                "SELECT path, name, is_dir, size, mtime, mime FROM file_index \
                 WHERE path >= ?1 AND path < ?2 AND norm_name LIKE ?3 ESCAPE '\\' \
                 ORDER BY is_dir DESC, name ASC LIMIT ?4",
            )
            .map_err(|e| format!("Prepare scoped search failed: {}", e))?;

        let rows = stmt
            .query_map(
                params![lower_bound, upper_bound, like_pattern, effective_limit],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3).unwrap_or(0),
                        row.get::<_, i64>(4).unwrap_or(0),
                        row.get::<_, String>(5).unwrap_or_default(),
                    ))
                },
            )
            .map_err(|e| format!("Query scoped search failed: {}", e))?;

        for r in rows {
            results.push(r.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare_cached(
                "SELECT path, name, is_dir, size, mtime, mime FROM file_index \
                 WHERE norm_name LIKE ?1 ESCAPE '\\' \
                 ORDER BY is_dir DESC, name ASC LIMIT ?2",
            )
            .map_err(|e| format!("Prepare global search failed: {}", e))?;

        let rows = stmt
            .query_map(params![like_pattern, effective_limit], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3).unwrap_or(0),
                    row.get::<_, i64>(4).unwrap_or(0),
                    row.get::<_, String>(5).unwrap_or_default(),
                ))
            })
            .map_err(|e| format!("Query global search failed: {}", e))?;

        for r in rows {
            results.push(r.map_err(|e| e.to_string())?);
        }
    }

    remember_rows(cache_key, &results);
    Ok(results)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VerifiedSearchItem {
    pub name: String,
    pub path: String,
    #[serde(rename = "isDirectory")]
    pub is_directory: bool,
    #[serde(rename = "contentType")]
    pub content_type: String,
    #[serde(rename = "contentLength")]
    pub content_length: i64,
    #[serde(rename = "lastModified")]
    pub last_modified: i64,
}

pub type SearchMetadataUpdate = (i64, i64, String, i64, i64, String);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VerifiedSearchPayload {
    pub results: Vec<VerifiedSearchItem>,
    pub metadata_updates: Vec<SearchMetadataUpdate>,
    pub metadata_unavailable: bool,
}

fn build_webdav_url(base_trimmed: &str, rel_p: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let rel_trimmed = rel_p.trim_start_matches('/');
    let mut out = String::with_capacity(base_trimmed.len() + 1 + rel_trimmed.len() + 16);
    out.push_str(base_trimmed);
    out.push('/');
    for &b in rel_trimmed.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' | b'/' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0x0F) as usize] as char);
            }
        }
    }
    out
}

fn is_unsafe_indexed_rel_path(rel_p: &str) -> bool {
    let trimmed = rel_p.strip_suffix('/').unwrap_or(rel_p);
    if trimmed.is_empty()
        || rel_p.starts_with('/')
        || rel_p.contains(['\\', '\0'])
        || Path::new(trimmed).is_absolute()
    {
        return true;
    }
    trimmed.split('/').any(|seg| {
        seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.starts_with('.')
            || seg == "@eaDir"
            || seg == "#recycle"
    })
}

struct ParentBoundaryMemo {
    root_canon: PathBuf,
    storage_boundary: String,
    #[cfg(unix)]
    root_dev: u64,
    cache: HashMap<String, Option<(PathBuf, bool)>>,
}

impl ParentBoundaryMemo {
    fn new(public_root: &str) -> Option<Self> {
        let root_canon = canonicalize_clean(Path::new(public_root)).ok()?;
        let parent = root_canon.parent()?;
        if parent == root_canon || parent.as_os_str().is_empty() {
            return None;
        }
        let storage_boundary = compute_storage_boundary(&root_canon);
        let root_resolved = resolve_directory(&root_canon, &root_canon, &storage_boundary)?;
        #[cfg(unix)]
        let root_dev = fs::symlink_metadata(&root_resolved).ok()?.dev();
        let mut cache = HashMap::with_capacity(64);
        cache.insert(String::new(), Some((root_resolved, true)));
        Some(Self {
            root_canon,
            storage_boundary,
            #[cfg(unix)]
            root_dev,
            cache,
        })
    }

    fn resolve_rel_parent(&mut self, rel_parent: &str) -> Option<PathBuf> {
        if let Some(cached) = self.cache.get(rel_parent) {
            return cached.as_ref().map(|(p, _)| p.clone());
        }

        #[cfg(not(unix))]
        {
            let candidate = self.root_canon.join(rel_parent);
            let res = resolve_directory(&candidate, &self.root_canon, &self.storage_boundary)
                .map(|p| (p, false));
            let out = res.as_ref().map(|(p, _)| p.clone());
            self.cache.insert(rel_parent.to_owned(), res);
            out
        }

        #[cfg(unix)]
        {
            let mut prefix = String::with_capacity(rel_parent.len());
            let mut parent_key = String::new();
            for seg in rel_parent.split('/') {
                if !prefix.is_empty() {
                    prefix.push('/');
                }
                prefix.push_str(seg);

                if let Some(existing) = self.cache.get(&prefix) {
                    if existing.is_none() {
                        return None;
                    }
                    parent_key.clear();
                    parent_key.push_str(&prefix);
                    continue;
                }

                if seg.is_empty()
                    || seg == "."
                    || seg == ".."
                    || seg.starts_with('.')
                    || seg == "@eaDir"
                    || seg == "#recycle"
                {
                    return None;
                }
                let parent_entry = self.cache.get(&parent_key).and_then(|v| v.clone());
                let resolved_step = match parent_entry {
                    None => None,
                    Some((parent_phys, true)) => {
                        let next_phys = parent_phys.join(seg);
                        match fs::symlink_metadata(&next_phys) {
                            Err(_) => None,
                            Ok(meta)
                                if meta.file_type().is_dir() && meta.dev() == self.root_dev =>
                            {
                                Some((next_phys, true))
                            }
                            Ok(_) => resolve_directory(
                                &self.root_canon.join(&prefix),
                                &self.root_canon,
                                &self.storage_boundary,
                            )
                            .map(|p| (p, false)),
                        }
                    }
                    Some((_, false)) => resolve_directory(
                        &self.root_canon.join(&prefix),
                        &self.root_canon,
                        &self.storage_boundary,
                    )
                    .map(|p| (p, false)),
                };

                let ok = resolved_step.is_some();
                self.cache.insert(prefix.clone(), resolved_step);
                if !ok {
                    return None;
                }
                parent_key.clear();
                parent_key.push_str(&prefix);
            }

            self.cache
                .get(rel_parent)
                .and_then(|v| v.as_ref().map(|(p, _)| p.clone()))
        }
    }
}

fn batch_symlink_metadata(paths: &[PathBuf]) -> Vec<io::Result<fs::Metadata>> {
    if paths.len() < 16 {
        return paths.iter().map(fs::symlink_metadata).collect();
    }
    let workers = 4usize.min(paths.len());
    let chunk_size = paths.len().div_ceil(workers);
    let mut chunks_iter = paths.chunks(chunk_size);
    let first_chunk = chunks_iter.next().unwrap_or(&[]);
    let rest_chunks: Vec<&[PathBuf]> = chunks_iter.collect();

    std::thread::scope(|s| {
        let mut spawned = Vec::with_capacity(rest_chunks.len());
        for chunk in rest_chunks {
            let handle_res = std::thread::Builder::new()
                .spawn_scoped(s, move || chunk.iter().map(fs::symlink_metadata).collect::<Vec<_>>());
            spawned.push((chunk, handle_res));
        }
        let mut out: Vec<io::Result<fs::Metadata>> = Vec::with_capacity(paths.len());
        out.extend(first_chunk.iter().map(fs::symlink_metadata));
        for (chunk, handle_res) in spawned {
            match handle_res {
                Ok(h) => match h.join() {
                    Ok(part) => out.extend(part),
                    Err(_) => {
                        for _ in 0..chunk.len() {
                            out.push(Err(io::Error::other("stat worker panicked")));
                        }
                    }
                },
                Err(_) => {
                    // Fallback inline if OS refused to spawn worker thread
                    out.extend(chunk.iter().map(fs::symlink_metadata));
                }
            }
        }
        out
    })
}

fn extract_fresh_mtime_ms(meta: &fs::Metadata, prev_size: i64, prev_mtime: i64, fresh_size: i64) -> i64 {
    let dur_opt = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    let Some(d) = dur_opt else {
        return 0;
    };
    let mtime_trunc = (d.as_secs() as i64) * 1000 + (d.subsec_millis() as i64);
    let mtime_py = (d.as_secs_f64() * 1000.0) as i64;
    if fresh_size == prev_size && (prev_mtime == mtime_trunc || prev_mtime == mtime_py) {
        prev_mtime
    } else {
        mtime_py
    }
}

fn verify_search_rows(
    rows: Vec<SearchRow>,
    public_root: &str,
    webdav_base: &str,
) -> VerifiedSearchPayload {
    if rows.is_empty() {
        return VerifiedSearchPayload {
            results: Vec::new(),
            metadata_updates: Vec::new(),
            metadata_unavailable: false,
        };
    }

    let base_trimmed = webdav_base.trim_end_matches('/');
    let mut memo_opt = ParentBoundaryMemo::new(public_root);
    let mut metadata_unavailable = false;

    enum RowStage {
        Directory(SearchRow),
        PendingFile { row: SearchRow, stat_idx: usize },
        Rejected,
    }

    let mut staged: Vec<RowStage> = Vec::with_capacity(rows.len());
    let mut stat_paths: Vec<PathBuf> = Vec::with_capacity(rows.len());

    for row in rows {
        let rel_p = &row.0;
        if is_unsafe_indexed_rel_path(rel_p) || memo_opt.is_none() {
            metadata_unavailable = true;
            staged.push(RowStage::Rejected);
            continue;
        }
        if row.2 != 0 {
            staged.push(RowStage::Directory(row));
            continue;
        }
        let (rel_parent, leaf_name) = match rel_p.rsplit_once('/') {
            Some((p, n)) => (p, n),
            None => ("", rel_p.as_str()),
        };
        if leaf_name.is_empty() || leaf_name == "." || leaf_name == ".." {
            metadata_unavailable = true;
            staged.push(RowStage::Rejected);
            continue;
        }
        let resolved_parent = memo_opt
            .as_mut()
            .and_then(|m| m.resolve_rel_parent(rel_parent));
        let Some(parent_dir) = resolved_parent else {
            metadata_unavailable = true;
            staged.push(RowStage::Rejected);
            continue;
        };
        let stat_idx = stat_paths.len();
        stat_paths.push(parent_dir.join(leaf_name));
        staged.push(RowStage::PendingFile { row, stat_idx });
    }

    let stat_results = batch_symlink_metadata(&stat_paths);
    let mut results = Vec::with_capacity(staged.len());
    let mut metadata_updates = Vec::new();

    for item in staged {
        match item {
            RowStage::Rejected => continue,
            RowStage::Directory((rel_p, name, _, size, mtime, mime)) => {
                results.push(VerifiedSearchItem {
                    name,
                    path: build_webdav_url(base_trimmed, &rel_p),
                    is_directory: true,
                    content_type: mime,
                    content_length: size,
                    last_modified: mtime,
                });
            }
            RowStage::PendingFile {
                row: (rel_p, name, _, prev_size, prev_mtime, mime),
                stat_idx,
            } => {
                let meta = match stat_results.get(stat_idx) {
                    Some(Ok(m)) if m.file_type().is_file() => m,
                    _ => {
                        metadata_unavailable = true;
                        continue;
                    }
                };
                let fresh_size = meta.len() as i64;
                let fresh_mtime = extract_fresh_mtime_ms(meta, prev_size, prev_mtime, fresh_size);
                if (fresh_size, fresh_mtime) != (prev_size, prev_mtime) {
                    metadata_updates.push((
                        fresh_size,
                        fresh_mtime,
                        rel_p.clone(),
                        prev_size,
                        prev_mtime,
                        public_root.to_owned(),
                    ));
                }
                results.push(VerifiedSearchItem {
                    name,
                    path: build_webdav_url(base_trimmed, &rel_p),
                    is_directory: false,
                    content_type: mime,
                    content_length: fresh_size,
                    last_modified: fresh_mtime,
                });
            }
        }
    }

    VerifiedSearchPayload {
        results,
        metadata_updates,
        metadata_unavailable,
    }
}

pub fn search_file_index_verified(
    db_path: &str,
    query: &str,
    root_param: &str,
    limit: i64,
    public_root: &str,
    webdav_base: &str,
) -> Result<VerifiedSearchPayload, String> {
    let rows = search_file_index(db_path, query, root_param, limit)?;
    Ok(verify_search_rows(rows, public_root, webdav_base))
}

pub fn search_file_index_verified_rpc(
    db_path: &str,
    query: &str,
    root_param: &str,
    limit: i64,
    public_root: &str,
    webdav_base: &str,
) -> Result<VerifiedSearchPayload, String> {
    let rows = search_file_index_rpc(db_path, query, root_param, limit)?;
    Ok(verify_search_rows(rows, public_root, webdav_base))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_escape_like() {
        assert_eq!(escape_like("100%_+"), "100\\%\\_+",);
        assert_eq!(escape_like("a\\b%c_d"), "a\\\\b\\%c\\_d");
    }

    #[test]
    fn test_search_sample_db_and_fts5_trigram() {
        let fts_file = fts_db_path("sample_index.db");
        let _ = fs::remove_file(&fts_file);

        // 1. Search without FTS
        let rows_plain = search_file_index("sample_index.db", "tài liệu", "", 300).unwrap();
        assert_eq!(rows_plain.len(), 1);
        assert_eq!(rows_plain[0].1, "Tài liệu tiếng Việt có dấu.docx");

        // 2. Build FTS5 trigram sidecar
        let indexed = build_fts_index("sample_index.db").unwrap();
        assert_eq!(indexed, 7);
        assert!(Path::new(&fts_file).is_file());

        // 3. Verify FTS5 fast path actually executes (not fallback) and matches 100%
        let (conn, has_fts) = open_search_connection("sample_index.db", &fts_file).unwrap();
        assert!(has_fts);
        let fts_direct = try_search_via_fts(&conn, "tai lieu", "%tai lieu%", "", 300);
        assert!(fts_direct.is_some(), "FTS5 trigram fast path must execute");
        assert_eq!(fts_direct.unwrap(), rows_plain);

        let rows_fts = search_file_index("sample_index.db", "tài liệu", "", 300).unwrap();
        assert_eq!(rows_fts, rows_plain);

        let scoped = search_file_index("sample_index.db", "pdf", "docs", 300).unwrap();
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].0, "docs/baocao.pdf");

        let miss = search_file_index("sample_index.db", "pdf", "photos", 300).unwrap();
        assert_eq!(miss.len(), 0);

        let _ = fs::remove_file(&fts_file);
    }

    #[cfg(unix)]
    #[test]
    fn rpc_search_reopens_an_atomically_replaced_catalogue() {
        fn fill(path: &Path, name: &str) {
            let conn = Connection::open(path).unwrap();
            conn.execute_batch(
                "CREATE TABLE index_state(id INTEGER PRIMARY KEY, generation INTEGER, catalogue_revision INTEGER);
                 INSERT INTO index_state VALUES(1, 2, 15);
                 CREATE TABLE file_index(path TEXT PRIMARY KEY, name TEXT, norm_name TEXT, is_dir INTEGER, size INTEGER, mtime INTEGER, mime TEXT);"
            ).unwrap();
            conn.execute("INSERT INTO file_index VALUES(?1,?1,?1,0,10,1,'text/plain')", [name]).unwrap();
        }
        let base = std::env::temp_dir().join(format!("rpc_search_{}.db", std::process::id()));
        let replacement = base.with_extension("next");
        let _ = fs::remove_file(&base);
        let _ = fs::remove_file(&replacement);
        fill(&base, "old.txt");
        fill(&replacement, "new.txt");
        let path = base.to_str().unwrap();
        assert_eq!(search_file_index_rpc(path, "txt", "", 10).unwrap()[0].0, "old.txt");
        assert_eq!(search_file_index_rpc(path, "txt", "", 10).unwrap()[0].0, "old.txt");
        fs::rename(&replacement, &base).unwrap();
        assert_eq!(search_file_index_rpc(path, "txt", "", 10).unwrap()[0].0, "new.txt");
        RPC_SEARCH_CONNECTION.with(|slot| *slot.borrow_mut() = None);
        fs::remove_file(&base).unwrap();
    }

    #[test]
    fn test_fts5_idempotent_skip_when_version_matches() {
        let tmp = std::env::temp_dir().join(format!("fts_idem_{}.db", std::process::id()));
        let db_str = tmp.to_string_lossy().to_string();
        let fts_str = fts_db_path(&db_str);
        let _ = fs::remove_file(&tmp);
        let _ = fs::remove_file(&fts_str);

        {
            let c = Connection::open(&tmp).unwrap();
            c.execute_batch(
                "CREATE TABLE index_state(id INTEGER PRIMARY KEY, generation INTEGER, catalogue_revision INTEGER);
                 INSERT INTO index_state VALUES(1, 2, 15);
                 CREATE TABLE file_index(path TEXT PRIMARY KEY, name TEXT, norm_name TEXT, is_dir INTEGER, size INTEGER, mtime INTEGER, mime TEXT);
                 INSERT INTO file_index VALUES('a.txt','a.txt','a.txt',0,10,1,'text/plain');",
            ).unwrap();
        }
        assert_eq!(build_fts_index(&db_str).unwrap(), 1);
        let mtime1 = fs::metadata(&fts_str).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(25));
        assert_eq!(build_fts_index(&db_str).unwrap(), 1);
        let mtime2 = fs::metadata(&fts_str).unwrap().modified().unwrap();
        assert_eq!(mtime1, mtime2, "FTS5 sidecar must not be rewritten when (gen, rev) unchanged");

        let _ = fs::remove_file(&tmp);
        let _ = fs::remove_file(&fts_str);
    }

    #[test]
    fn test_fts5_adaptive_selectivity_skips_broad_terms_and_preserves_exact_order() {
        let tmp = std::env::temp_dir().join(format!("fts_adapt_{}.db", std::process::id()));
        let db_str = tmp.to_string_lossy().to_string();
        let fts_str = fts_db_path(&db_str);
        let _ = fs::remove_file(&tmp);
        let _ = fs::remove_file(&fts_str);

        {
            let mut c = Connection::open(&tmp).unwrap();
            c.execute_batch(
                "CREATE TABLE index_state(id INTEGER PRIMARY KEY, generation INTEGER, catalogue_revision INTEGER);
                 INSERT INTO index_state VALUES(1, 1, 7);
                 CREATE TABLE file_index(path TEXT PRIMARY KEY, name TEXT, norm_name TEXT, is_dir INTEGER, size INTEGER, mtime INTEGER, mime TEXT);
                 CREATE INDEX idx_file_search_order ON file_index(is_dir DESC, name ASC, norm_name);",
            ).unwrap();
            let tx = c.transaction().unwrap();
            {
                let mut ins = tx.prepare(
                    "INSERT INTO file_index VALUES (?1, ?2, ?3, ?4, 100, 1000, 'image/jpeg')"
                ).unwrap();
                for i in 0..5000 {
                    let is_dir = if i == 2500 { 1 } else { 0 };
                    let name = if i % 1000 == 0 {
                        format!("Kim Anh {:04}.jpg", i)
                    } else {
                        format!("photo_{:04}.jpg", i)
                    };
                    let norm = remove_diacritics(&name.to_lowercase());
                    let path = format!("album_{}/{name}", i % 10);
                    ins.execute(params![path, name, norm, is_dir]).unwrap();
                }
            }
            tx.commit().unwrap();
        }

        let plain_rare = search_file_index(&db_str, "Kim Anh", "", 300).unwrap();
        let plain_broad = search_file_index(&db_str, "jpg", "", 300).unwrap();
        assert_eq!(plain_rare.len(), 5);
        assert_eq!(plain_broad.len(), 300);

        assert_eq!(build_fts_index(&db_str).unwrap(), 5000);
        let (conn, has_fts) = open_search_connection(&db_str, &fts_str).unwrap();
        assert!(has_fts);

        // Rare term must execute via FTS5 and match plain LIKE 100%
        let fts_rare = try_search_via_fts(&conn, "kim anh", "%kim anh%", "", 300);
        assert!(fts_rare.is_some(), "Selective query must use FTS5");
        assert_eq!(fts_rare.unwrap(), plain_rare);

        // Broad term ("jpg" matching all 5000 rows > candidate cap) must bypass FTS5 join+sort
        // so idx_file_search_order streams the first 300 rows directly, matching plain 100%.
        let fts_broad = try_search_via_fts(&conn, "jpg", "%jpg%", "", 300);
        assert!(fts_broad.is_none(), "High-frequency query must delegate to covering index order scan");
        let full_broad = search_file_index(&db_str, "jpg", "", 300).unwrap();
        assert_eq!(full_broad, plain_broad);

        // Stat-only revision advance must update fts_meta without rebuilding 5000 rows
        conn.close().unwrap();
        {
            let c = Connection::open(&tmp).unwrap();
            c.execute("UPDATE index_state SET catalogue_revision=8 WHERE id=1", []).unwrap();
        }
        assert!(advance_fts_revision(&db_str, 1, 7, 8).unwrap());
        assert!(!advance_fts_revision(&db_str, 1, 8, 7).unwrap());
        assert!(!advance_fts_revision(&db_str, 1, 8, 0).unwrap());
        assert!(!advance_fts_revision(&db_str, 1, 7, 9).unwrap());
        let (conn2, _) = open_search_connection(&db_str, &fts_str).unwrap();
        assert_eq!(try_search_via_fts(&conn2, "kim anh", "%kim anh%", "", 300).unwrap(), plain_rare);
        conn2.close().unwrap();

        let _ = fs::remove_file(&tmp);
        let _ = fs::remove_file(&fts_str);
    }

    #[test]
    fn test_search_verified_updates_grown_files_skips_missing_and_quotes_urls() {
        let base_dir = std::env::temp_dir().join(format!("search_ver_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base_dir);
        let pub_root = base_dir.join("public");
        let album = pub_root.join("Tài liệu+%_");
        let hidden = pub_root.join(".secret");
        fs::create_dir_all(&album).unwrap();
        fs::create_dir_all(&hidden).unwrap();

        let f_grown = album.join("Ảnh 100%_+.jpg");
        fs::write(&f_grown, b"0123456789abcdef").unwrap();
        fs::write(hidden.join("leak.jpg"), b"secret").unwrap();

        let db_file = base_dir.join("idx.db");
        let db_str = db_file.to_string_lossy().to_string();
        {
            let c = Connection::open(&db_file).unwrap();
            c.execute_batch(
                "CREATE TABLE index_state(id INTEGER PRIMARY KEY, generation INTEGER, catalogue_revision INTEGER);
                 INSERT INTO index_state VALUES(1, 1, 1);
                 CREATE TABLE file_index(path TEXT PRIMARY KEY, name TEXT, norm_name TEXT, is_dir INTEGER, size INTEGER, mtime INTEGER, mime TEXT);",
            ).unwrap();
            c.execute(
                "INSERT INTO file_index VALUES('Tài liệu+%_', 'Tài liệu+%_', 'tai lieu+%_', 1, 0, 500, 'folder')",
                [],
            ).unwrap();
            c.execute(
                "INSERT INTO file_index VALUES('Tài liệu+%_/Ảnh 100%_+.jpg', 'Ảnh 100%_+.jpg', 'anh 100%_+.jpg', 0, 3, 100, 'image/jpeg')",
                [],
            ).unwrap();
            c.execute(
                "INSERT INTO file_index VALUES('Tài liệu+%_/deleted_anh.jpg', 'deleted_anh.jpg', 'deleted_anh.jpg', 0, 9, 100, 'image/jpeg')",
                [],
            ).unwrap();
            c.execute(
                "INSERT INTO file_index VALUES('.secret/leak.jpg', 'leak.jpg', 'anh leak.jpg', 0, 6, 100, 'image/jpeg')",
                [],
            ).unwrap();
            c.execute(
                "INSERT INTO file_index VALUES('../escape_dir', 'escape_dir', 'tai lieu escape', 1, 0, 500, 'folder')",
                [],
            ).unwrap();
        }

        let verified = search_file_index_verified(
            &db_str,
            "100%_+.",
            "",
            300,
            pub_root.to_str().unwrap(),
            "http://192.168.100.254:8822/webdav/",
        )
        .unwrap();
        assert!(!verified.metadata_unavailable);
        assert_eq!(verified.results.len(), 1);
        assert_eq!(verified.results[0].name, "Ảnh 100%_+.jpg");
        assert_eq!(verified.results[0].content_length, 16);
        assert!(!verified.results[0].is_directory);
        assert_eq!(
            verified.results[0].path,
            "http://192.168.100.254:8822/webdav/T%C3%A0i%20li%E1%BB%87u%2B%25_/%E1%BA%A2nh%20100%25_%2B.jpg"
        );
        assert_eq!(verified.metadata_updates.len(), 1);
        assert_eq!(verified.metadata_updates[0].0, 16);
        assert_eq!(verified.metadata_updates[0].2, "Tài liệu+%_/Ảnh 100%_+.jpg");
        assert_eq!(verified.metadata_updates[0].3, 3);

        // Missing file and hidden-dir file must be excluded and flag metadata_unavailable=true
        let verified_all = search_file_index_verified(
            &db_str,
            "anh",
            "",
            300,
            pub_root.to_str().unwrap(),
            "http://192.168.100.254:8822/webdav/",
        )
        .unwrap();
        assert!(verified_all.metadata_unavailable);
        assert_eq!(verified_all.results.len(), 1);
        assert_eq!(verified_all.results[0].name, "Ảnh 100%_+.jpg");

        // Valid directory row must pass through without lstat while unsafe directory row is rejected
        let verified_dir = search_file_index_verified(
            &db_str,
            "tai lieu",
            "",
            300,
            pub_root.to_str().unwrap(),
            "http://192.168.100.254:8822/webdav/",
        )
        .unwrap();
        assert!(verified_dir.metadata_unavailable);
        assert_eq!(verified_dir.results.len(), 1);
        assert_eq!(verified_dir.results[0].name, "Tài liệu+%_");
        assert!(verified_dir.results[0].is_directory);

        let _ = fs::remove_dir_all(&base_dir);
    }
}
