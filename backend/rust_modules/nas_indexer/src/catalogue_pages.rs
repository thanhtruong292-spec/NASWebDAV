use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Debug, Serialize, Clone, Default)]
pub struct TopDirBucket {
    pub size_bytes: u64,
    pub files: u64,
}

#[derive(Debug, Serialize, Clone)]
pub struct TopDirsUsageResult {
    pub ready: bool,
    pub catalogue_revision: i64,
    pub all_files: u64,
    pub media_files: u64,
    pub dirs: BTreeMap<String, TopDirBucket>,
}

#[derive(Debug, Serialize, Clone)]
pub struct MediaPageResult {
    pub ready: bool,
    pub warm_ok: bool,
    pub root: String,
    pub catalogue_revision: i64,
    pub all_files: u64,
    pub media_total: u64,
    pub rows: Vec<(String, String)>,
}

#[derive(Debug, Serialize, Clone)]
pub struct WorkFileEntry {
    pub path: String,
    pub name: Option<String>,
    pub size: Option<i64>,
    pub mtime: Option<i64>,
    pub mime: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct WorkFilesPageResponse {
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalogue_revision: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_generation: Option<i64>,
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<WorkFileEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eof: Option<bool>,
}

struct CachedCatalogueSnapshot {
    db_path: String,
    generation: i64,
    revision: i64,
    all_files: u64,
    media_files: u64,
    duplicate_files: Option<u64>,
    top_dirs: BTreeMap<String, TopDirBucket>,
}

static SNAPSHOT_CACHE: Mutex<Option<CachedCatalogueSnapshot>> = Mutex::new(None);

/// Exact match with `MEDIA_ALL_EXTS` in `nas_api_server.py` (`MEDIA_IMAGE_EXTS | MEDIA_VIDEO_EXTS`).
#[inline]
pub fn is_thumb_media_ext(name: &str) -> bool {
    let bytes = name.as_bytes();
    let dot_idx = match bytes.iter().rposition(|&b| b == b'.') {
        Some(i) => i,
        None => return false,
    };
    let ext = &bytes[dot_idx + 1..];
    if ext.is_empty() || ext.len() > 4 {
        return false;
    }
    let mut lower = [0u8; 4];
    for (i, &b) in ext.iter().enumerate() {
        lower[i] = b.to_ascii_lowercase();
    }
    matches!(
        &lower[..ext.len()],
        b"jpg"
            | b"jpeg"
            | b"png"
            | b"webp"
            | b"heic"
            | b"heif"
            | b"bmp"
            | b"gif"
            | b"mp4"
            | b"mkv"
            | b"avi"
            | b"mov"
            | b"mpg"
            | b"mpeg"
            | b"wmv"
            | b"flv"
            | b"ts"
            | b"m4v"
    )
}

/// Exact match with `target_exts` in `api_organize_legacy_videos` (`nas_api_server.py:14187`).
#[inline]
pub fn is_legacy_video_ext(name: &str) -> bool {
    let bytes = name.as_bytes();
    let dot_idx = match bytes.iter().rposition(|&b| b == b'.') {
        Some(i) => i,
        None => return false,
    };
    if dot_idx == 0 || bytes[..dot_idx].iter().all(|&b| b == b'.') {
        return false;
    }
    let ext = &bytes[dot_idx + 1..];
    if ext.is_empty() || ext.len() > 4 {
        return false;
    }
    let mut lower = [0u8; 4];
    for (i, &b) in ext.iter().enumerate() {
        lower[i] = b.to_ascii_lowercase();
    }
    matches!(
        &lower[..ext.len()],
        b"mpg" | b"mpeg" | b"avi" | b"wmv" | b"flv" | b"mkv" | b"mov" | b"ts" | b"m4v" | b"3gp"
    )
}

#[inline]
fn is_skipped_top_dir(seg: &str) -> bool {
    seg.is_empty()
        || seg.starts_with('.')
        || matches!(
            seg,
            "@eaDir" | "#recycle"
        )
}

fn ensure_snapshot_stats(
    conn: &Connection,
    db_path: &str,
    generation: i64,
    revision: i64,
) -> Result<(u64, u64, BTreeMap<String, TopDirBucket>), String> {
    if let Ok(guard) = SNAPSHOT_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.db_path == db_path && cached.generation == generation && cached.revision == revision {
                return Ok((cached.all_files, cached.media_files, cached.top_dirs.clone()));
            }
        }
    }

    let mut stmt = conn
        .prepare("SELECT path, name, size FROM file_index WHERE is_dir=0")
        .map_err(|e| format!("Prepare snapshot scan failed: {}", e))?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;

    let mut all_files: u64 = 0;
    let mut media_files: u64 = 0;
    let mut top_dirs: BTreeMap<String, TopDirBucket> = BTreeMap::new();

    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        all_files += 1;
        let name_ref = row.get_ref(1).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
        if is_thumb_media_ext(name_ref) {
            media_files += 1;
        }
        let sz_i64: i64 = row.get::<_, i64>(2).unwrap_or(0);
        let sz = if sz_i64 > 0 { sz_i64 as u64 } else { 0 };
        let path_ref = row.get_ref(0).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
        if let Some(slash_idx) = path_ref.find('/') {
            let first_seg = &path_ref[..slash_idx];
            if !is_skipped_top_dir(first_seg) {
                if let Some(bucket) = top_dirs.get_mut(first_seg) {
                    bucket.files += 1;
                    bucket.size_bytes = bucket.size_bytes.saturating_add(sz);
                } else {
                    top_dirs.insert(
                        first_seg.to_string(),
                        TopDirBucket {
                            size_bytes: sz,
                            files: 1,
                        },
                    );
                }
            }
        }
    }

    if let Ok(mut guard) = SNAPSHOT_CACHE.lock() {
        *guard = Some(CachedCatalogueSnapshot {
            db_path: db_path.to_string(),
            generation,
            revision,
            all_files,
            media_files,
            duplicate_files: None,
            top_dirs: top_dirs.clone(),
        });
    }

    Ok((all_files, media_files, top_dirs))
}

fn ensure_duplicate_count(
    conn: &Connection,
    db_path: &str,
    generation: i64,
    revision: i64,
) -> Result<u64, String> {
    if let Ok(guard) = SNAPSHOT_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.db_path == db_path && cached.generation == generation && cached.revision == revision {
                if let Some(dup_cnt) = cached.duplicate_files {
                    return Ok(dup_cnt);
                }
            }
        }
    }

    let dup_cnt: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM file_index WHERE is_dir=0 AND EXISTS (\
             SELECT 1 FROM file_index AS other WHERE other.is_dir=0 \
             AND other.size=file_index.size AND other.path<>file_index.path)",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let dup_u64 = dup_cnt.max(0) as u64;

    if let Ok(mut guard) = SNAPSHOT_CACHE.lock() {
        if let Some(cached) = guard.as_mut() {
            if cached.db_path == db_path && cached.generation == generation && cached.revision == revision {
                cached.duplicate_files = Some(dup_u64);
            }
        }
    }
    Ok(dup_u64)
}

fn read_state_full(conn: &Connection) -> Result<Option<(String, i64, i64, i64, f64, i64)>, String> {
    let has_built: bool = conn
        .prepare("PRAGMA table_info(index_state)")
        .and_then(|mut s| {
            let cols: Vec<String> = s
                .query_map([], |r| r.get::<_, String>(1))?
                .flatten()
                .collect();
            Ok(cols.iter().any(|c| c == "built"))
        })
        .unwrap_or(false);

    let sql = if has_built {
        "SELECT root, generation, ready, catalogue_revision, scanned_at, built FROM index_state WHERE id=1"
    } else {
        "SELECT root, generation, ready, catalogue_revision, scanned_at, 0 FROM index_state WHERE id=1"
    };

    match conn.query_row(sql, [], |r| {
        Ok((
            r.get::<_, String>(0).unwrap_or_default(),
            r.get::<_, i64>(1).unwrap_or(0),
            r.get::<_, i64>(2).unwrap_or(0),
            r.get::<_, i64>(3).unwrap_or(0),
            r.get::<_, f64>(4).unwrap_or(0.0),
            r.get::<_, i64>(5).unwrap_or(0),
        ))
    }) {
        Ok(t) => Ok(Some(t)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Fast cached media counts + top-level directory usage summary from `file_index` (0ms HDD head movement!).
pub fn query_top_dirs_and_counts(db_path: &str, expected_root: &str) -> Result<TopDirsUsageResult, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).map_err(|e| e.to_string())?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));

    let st = match read_state_full(&conn)? {
        Some(s) => s,
        None => {
            return Ok(TopDirsUsageResult {
                ready: false,
                catalogue_revision: 0,
                all_files: 0,
                media_files: 0,
                dirs: BTreeMap::new(),
            })
        }
    };
    let (root, generation, ready, revision, _scanned_at, built) = st;
    let warm_ok = !root.is_empty()
        && (expected_root.is_empty() || root == expected_root)
        && (ready != 0 || built != 0);

    if !warm_ok {
        return Ok(TopDirsUsageResult {
            ready: false,
            catalogue_revision: revision,
            all_files: 0,
            media_files: 0,
            dirs: BTreeMap::new(),
        });
    }

    let (all_files, media_files, dirs) = ensure_snapshot_stats(&conn, db_path, generation, revision)?;
    Ok(TopDirsUsageResult {
        ready: ready != 0,
        catalogue_revision: revision,
        all_files,
        media_files,
        dirs,
    })
}

/// Fast media page scan for `_thumbnail_generator` (`_scan_roots` + cached `media_total`).
pub fn query_media_page(
    db_path: &str,
    after_path: &str,
    limit: usize,
    include_total: bool,
) -> Result<MediaPageResult, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).map_err(|e| e.to_string())?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));
    query_media_page_connected(&conn, db_path, after_path, limit, include_total)
}

pub fn query_media_page_connected(
    conn: &Connection,
    db_path: &str,
    after_path: &str,
    limit: usize,
    include_total: bool,
) -> Result<MediaPageResult, String> {
    let snapshot = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let conn = &*snapshot;
    let st = match read_state_full(&conn)? {
        Some(s) => s,
        None => {
            return Ok(MediaPageResult {
                ready: false,
                warm_ok: false,
                root: String::new(),
                catalogue_revision: 0,
                all_files: 0,
                media_total: 0,
                rows: Vec::new(),
            })
        }
    };
    let (root, generation, ready, revision, _scanned_at, built) = st;
    if root.is_empty() {
        return Ok(MediaPageResult {
            ready: false,
            warm_ok: false,
            root,
            catalogue_revision: revision,
            all_files: 0,
            media_total: 0,
            rows: Vec::new(),
        });
    }

    let has_any = if ready != 0 || built != 0 {
        true
    } else {
        conn.query_row("SELECT 1 FROM file_index WHERE is_dir=0 LIMIT 1", [], |_| Ok(true))
            .unwrap_or(false)
    };
    if !has_any {
        return Ok(MediaPageResult {
            ready: false,
            warm_ok: false,
            root,
            catalogue_revision: revision,
            all_files: 0,
            media_total: 0,
            rows: Vec::new(),
        });
    }

    let (all_files, media_total) = if include_total {
        let (all_files, media_total, _) = ensure_snapshot_stats(&conn, db_path, generation, revision)?;
        (all_files, media_total)
    } else {
        (0, 0)
    };
    let cap = limit.clamp(1, 2048);
    let mut out_rows = Vec::with_capacity(cap.min(512));

    if limit > 0 {
        // The unary plus keeps SQLite on the path index instead of sorting the whole is_dir range.
        let mut stmt = conn
            .prepare_cached("SELECT path, name FROM file_index WHERE +is_dir=0 AND path > ?1 ORDER BY path")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![after_path]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let name_ref = row.get_ref(1).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
            if !is_thumb_media_ext(name_ref) {
                continue;
            }
            let path_str = row.get_ref(0).ok().and_then(|v| v.as_str().ok()).unwrap_or("").to_string();
            out_rows.push((path_str, name_ref.to_string()));
            if out_rows.len() >= cap {
                break;
            }
        }
    }

    Ok(MediaPageResult {
        ready: ready != 0,
        warm_ok: true,
        root,
        catalogue_revision: revision,
        all_files,
        media_total,
        rows: out_rows,
    })
}

/// Fast index-ordered count of media files with `path <= after_path` (when revision changed across checkpoints).
pub fn count_media_up_to(db_path: &str, after_path: &str) -> Result<u64, String> {
    if after_path.is_empty() {
        return Ok(0);
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).map_err(|e| e.to_string())?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));

    let mut stmt = conn
        .prepare("SELECT name FROM file_index WHERE is_dir=0 AND path <= ?1 ORDER BY path")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![after_path]).map_err(|e| e.to_string())?;
    let mut cnt: u64 = 0;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let name_ref = row.get_ref(0).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
        if is_thumb_media_ext(name_ref) {
            cnt += 1;
        }
    }
    Ok(cnt)
}

/// Accelerated `POST /api/work/files` page query with cached totals per `(generation, catalogue_revision)`.
pub fn query_work_files_page(
    db_path: &str,
    expected_root: &str,
    job_name: &str,
    cursor: &str,
    limit: usize,
    include_total: bool,
    expected_revision: Option<i64>,
    now_secs: f64,
    freshness_secs: f64,
) -> Result<WorkFilesPageResponse, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).map_err(|e| e.to_string())?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));

    conn.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    let st = match read_state_full(&conn)? {
        Some(s) => s,
        None => {
            return Ok(WorkFilesPageResponse {
                status: 409,
                error: Some("catalogue_not_ready".to_string()),
                retry_after: Some(30),
                source: None,
                catalogue_revision: None,
                index_generation: None,
                total: None,
                files: None,
                next_cursor: None,
                eof: None,
            })
        }
    };
    let (root, generation, ready, revision, scanned_at, _built) = st;
    if expected_root.is_empty()
        || root != expected_root
        || ready == 0
        || (now_secs - scanned_at) > freshness_secs
    {
        return Ok(WorkFilesPageResponse {
            status: 409,
            error: Some("catalogue_not_ready".to_string()),
            retry_after: Some(30),
            source: None,
            catalogue_revision: None,
            index_generation: None,
            total: None,
            files: None,
            next_cursor: None,
            eof: None,
        });
    }

    if let Some(exp_rev) = expected_revision {
        if exp_rev != revision {
            return Ok(WorkFilesPageResponse {
                status: 409,
                error: Some("catalogue_changed".to_string()),
                retry_after: None,
                source: None,
                catalogue_revision: Some(revision),
                index_generation: None,
                total: None,
                files: None,
                next_cursor: None,
                eof: None,
            });
        }
    }

    let cap = limit.clamp(1, 512);
    let total = if include_total {
        match job_name {
            "thumbnail" => {
                let (_, media_files, _) = ensure_snapshot_stats(&conn, db_path, generation, revision)?;
                Some(media_files)
            }
            "duplicates" => Some(ensure_duplicate_count(&conn, db_path, generation, revision)?),
            _ => {
                let (all_files, _, _) = ensure_snapshot_stats(&conn, db_path, generation, revision)?;
                Some(all_files)
            }
        }
    } else {
        None
    };

    let mut files = Vec::with_capacity(cap.min(256));
    let mut last_raw_path: Option<String> = None;

    if job_name == "duplicates" {
        let mut stmt = conn
            .prepare(
                "SELECT path, name, size, mtime, mime FROM file_index \
                 WHERE +file_index.is_dir=0 AND path > ?1 AND EXISTS (\
                     SELECT 1 FROM file_index AS other WHERE other.is_dir=0 \
                     AND other.size=file_index.size AND other.path<>file_index.path\
                 ) ORDER BY path LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![cursor, cap as i64]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let raw_p: String = row.get(0).map_err(|e| e.to_string())?;
            let name = row.get(1).map_err(|e| e.to_string())?;
            let size = row.get(2).map_err(|e| e.to_string())?;
            let mtime = row.get(3).map_err(|e| e.to_string())?;
            let mime = row.get(4).map_err(|e| e.to_string())?;
            last_raw_path = Some(raw_p.clone());
            files.push(WorkFileEntry {
                path: format!("/webdav/{}", raw_p),
                name,
                size,
                mtime,
                mime,
            });
        }
    } else {
        let filter_media = job_name == "thumbnail";
        let mut stmt = conn
            .prepare("SELECT path, name, size, mtime, mime FROM file_index WHERE +is_dir=0 AND path > ?1 ORDER BY path")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![cursor]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let name_ref = row.get_ref(1).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
            if filter_media && !is_thumb_media_ext(name_ref) {
                continue;
            }
            let raw_p = row.get_ref(0).ok().and_then(|v| v.as_str().ok()).unwrap_or("").to_string();
            let size = row.get(2).map_err(|e| e.to_string())?;
            let mtime = row.get(3).map_err(|e| e.to_string())?;
            let mime = row.get(4).map_err(|e| e.to_string())?;
            last_raw_path = Some(raw_p.clone());
            files.push(WorkFileEntry {
                path: format!("/webdav/{}", raw_p),
                name: row.get(1).map_err(|e| e.to_string())?,
                size,
                mtime,
                mime,
            });
            if files.len() >= cap {
                break;
            }
        }
    }

    let eof = files.len() < cap;
    let next_cursor = last_raw_path.unwrap_or_else(|| cursor.to_string());

    Ok(WorkFilesPageResponse {
        status: 200,
        error: None,
        retry_after: None,
        source: Some("file_index"),
        catalogue_revision: Some(revision),
        index_generation: Some(generation),
        total,
        files: Some(files),
        next_cursor: Some(next_cursor),
        eof: Some(eof),
    })
}

/// List non-MP4 legacy videos from `file_index` without walking 400k files on disk (`api_organize_legacy_videos`).
pub fn query_legacy_videos(db_path: &str, expected_root: &str, limit: usize) -> Result<Option<(i64, u64, bool, Vec<String>)>, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).map_err(|e| e.to_string())?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));

    conn.execute_batch("BEGIN").map_err(|err| err.to_string())?;
    let st = match read_state_full(&conn)? {
        Some(s) => s,
        None => return Ok(None),
    };
    let (root, _generation, ready, revision, _scanned_at, _built) = st;
    if ready == 0 || (!expected_root.is_empty() && root != expected_root) {
        return Ok(None);
    }

    let cap = if limit == 0 { 20_000 } else { limit };
    let mut scanned: u64 = 0;
    let mut truncated = false;
    let mut matches = Vec::new();

    let mut stmt = conn
        .prepare("SELECT path, name FROM file_index WHERE +is_dir=0 ORDER BY path")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let path_ref = row.get_ref(0).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
        if path_ref.starts_with("Other Video/")
            || path_ref == "Other Video"
            || path_ref.split('/').any(|seg| seg.starts_with('.') || seg == "#recycle")
        {
            continue;
        }
        if scanned >= cap as u64 {
            truncated = true;
            break;
        }
        scanned += 1;
        let name_ref = row.get_ref(1).ok().and_then(|v| v.as_str().ok()).unwrap_or("");
        if is_legacy_video_ext(name_ref) {
            if matches.len() >= cap {
                truncated = true;
                break;
            }
            matches.push(path_ref.to_string());
        }
    }

    Ok(Some((revision, scanned, truncated, matches)))
}
