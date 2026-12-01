use crate::diacritics::remove_diacritics;
use rusqlite::{params, Connection, OpenFlags};
#[cfg(unix)]
use std::cell::RefCell;
use std::collections::VecDeque;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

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

fn try_search_via_fts(
    conn: &Connection,
    norm_query: &str,
    like_pattern: &str,
    root_clean: &str,
    effective_limit: i64,
) -> Option<Vec<SearchRow>> {
    if norm_query.chars().count() < 3 {
        return None;
    }

    let (src_gen, src_rev) = read_index_state_version(conn);

    let query_result = (|| -> Option<Vec<SearchRow>> {
        let fts_meta: (i64, i64) = conn
            .query_row(
                "SELECT generation, catalogue_revision FROM fts.fts_meta WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok()?;

        // Chỉ dùng FTS5 khi khớp đúng phiên bản catalogue hiện tại
        if fts_meta != (src_gen, src_rev) {
            return None;
        }

        let fts_phrase = format_fts5_phrase(norm_query);
        let mut results = Vec::new();

        if !root_clean.is_empty() {
            let lower_bound = format!("{}/", root_clean);
            let upper_bound = format!("{}0", root_clean);
            let mut stmt = conn
                .prepare_cached(
                    "SELECT fi.path, fi.name, fi.is_dir, fi.size, fi.mtime, fi.mime \
                     FROM fts.file_fts AS ff \
                     JOIN main.file_index AS fi ON fi.rowid = ff.rowid \
                     WHERE ff.norm_name MATCH ?1 \
                       AND fi.path >= ?2 AND fi.path < ?3 \
                       AND fi.norm_name LIKE ?4 ESCAPE '\\' \
                     ORDER BY fi.is_dir DESC, fi.name ASC LIMIT ?5",
                )
                .ok()?;

            let rows = stmt
                .query_map(
                    params![fts_phrase, lower_bound, upper_bound, like_pattern, effective_limit],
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
                .ok()?;

            for r in rows {
                results.push(r.ok()?);
            }
        } else {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT fi.path, fi.name, fi.is_dir, fi.size, fi.mtime, fi.mime \
                     FROM fts.file_fts AS ff \
                     JOIN main.file_index AS fi ON fi.rowid = ff.rowid \
                     WHERE ff.norm_name MATCH ?1 \
                       AND fi.norm_name LIKE ?2 ESCAPE '\\' \
                     ORDER BY fi.is_dir DESC, fi.name ASC LIMIT ?3",
                )
                .ok()?;

            let rows = stmt
                .query_map(params![fts_phrase, like_pattern, effective_limit], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3).unwrap_or(0),
                        row.get::<_, i64>(4).unwrap_or(0),
                        row.get::<_, String>(5).unwrap_or_default(),
                    ))
                })
                .ok()?;

            for r in rows {
                results.push(r.ok()?);
            }
        }

        Some(results)
    })();

    query_result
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
        let saved = slot.as_ref().unwrap();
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
}
