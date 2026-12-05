use crate::mp4_parser::parse_mp4_header;
use rayon::prelude::*;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};
use walkdir::{DirEntry, WalkDir};

#[derive(Debug, Serialize, Default)]
pub struct DirUsageResult {
    pub total: u64,
    pub count: u64,
    pub partial: bool,
}

#[derive(Debug, Serialize, Default)]
pub struct BrokenMp4ScanResult {
    pub total_scanned: u64,
    pub suspect_files: Vec<String>,
}

#[derive(Debug, Serialize, Default)]
pub struct UsbPlanResult {
    pub files_total: u64,
    pub bytes_total: u64,
}

#[derive(Debug, Serialize, Default)]
pub struct CleanTreeResult {
    pub deleted_files: u64,
    pub deleted_dirs: u64,
    pub deleted_broken_flv: u64,
    pub scanned: u64,
}

#[derive(Debug, Serialize, Default)]
pub struct ScrubZeroResult {
    pub removed: u64,
    pub scanned: u64,
}

#[derive(Debug, Serialize, Default)]
pub struct LivestreamJunkResult {
    pub removed: u64,
    pub orphan_ts_candidate: Option<String>,
}

#[inline]
fn is_ignored_usage_dir(entry: &DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    match entry.file_name().to_str() {
        Some(".nas_meta") | Some(".thumbnails") | Some("@eaDir") => true,
        _ => false,
    }
}

/// Tính nhanh dung lượng thư mục bằng Rust `walkdir` (zero-GIL, dừng sớm theo `max_files` & `max_seconds`).
/// Trả kết quả từng phần nếu hết thời gian hoặc không đọc được toàn bộ cây.
pub fn compute_dir_usage(path: &Path, max_files: u64, max_seconds: f64) -> DirUsageResult {
    if !path.exists() {
        return DirUsageResult::default();
    }
    let start = Instant::now();
    let mut result = DirUsageResult::default();
    let mut entries = WalkDir::new(path).follow_links(false).into_iter();
    loop {
        if start.elapsed().as_secs_f64() > max_seconds {
            result.partial = true;
            break;
        }
        let Some(entry_res) = entries.next() else {
            break;
        };
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => {
                result.partial = true;
                continue;
            }
        };
        if entry.depth() != 0 && is_ignored_usage_dir(&entry) {
            entries.skip_current_dir();
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        if result.count >= max_files {
            result.partial = true;
            break;
        }
        match entry.metadata() {
            Ok(meta) => {
                result.total = result.total.saturating_add(meta.len());
                result.count += 1;
            }
            Err(_) => result.partial = true,
        }
    }
    result
}

/// Quét MP4 bằng Rust, bỏ qua thư mục cách ly và giữ thứ tự duyệt trong kết quả.
pub fn scan_broken_mp4_candidates(scan_dir: &Path, workers: usize) -> BrokenMp4ScanResult {
    if !scan_dir.is_dir() {
        return BrokenMp4ScanResult::default();
    }

    // Keep only one batch of paths in addition to the public list of suspects.
    const BATCH_SIZE: usize = 256;
    let mut paths = WalkDir::new(scan_dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || !entry.file_type().is_dir()
                || !entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| name.contains("_broken_quarantine"))
        })
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file())
        .filter_map(|entry| {
            let path = entry.path();
            let ext = path.extension()?.to_str()?;
            if ext.eq_ignore_ascii_case("mp4") && !path.to_str()?.contains("_broken_quarantine") {
                entry.into_path().into_os_string().into_string().ok()
            } else {
                None
            }
        });

    let mut result = BrokenMp4ScanResult::default();
    let workers = workers.clamp(1, 4);
    let check = |path: String| match parse_mp4_header(Path::new(&path)) {
        Ok(info) if info.valid && info.has_moov => None,
        _ => Some(path),
    };
    loop {
        let batch: Vec<_> = paths.by_ref().take(BATCH_SIZE).collect();
        if batch.is_empty() {
            break;
        }
        result.total_scanned += batch.len() as u64;
        match crate::shared_rayon_pool(workers) {
            Some(pool) => {
                let suspects: Vec<_> =
                    pool.install(|| batch.into_par_iter().filter_map(check).collect());
                result.suspect_files.extend(suspects);
            }
            None => result
                .suspect_files
                .extend(batch.into_iter().filter_map(check)),
        }
    }
    result
}

#[inline]
fn is_app_temp_name(name: &str) -> bool {
    if name.is_empty() || name.starts_with('.') {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    lower.starts_with("__upload") || lower.contains(".restore-tmp.")
}

/// Build the initial USB import JSONL plan (`{"rel": ..., "size": ...}\n`) in a single zero-GIL `walkdir` pass.
pub fn build_usb_import_plan(src_root: &Path, out_plan_file: &Path) -> Result<UsbPlanResult, String> {
    if !src_root.is_dir() {
        return Err("src_root_not_dir".to_string());
    }
    let file = File::create(out_plan_file).map_err(|e| format!("create_plan_failed: {}", e))?;
    let mut writer = BufWriter::with_capacity(64 * 1024, file);
    let mut files_total: u64 = 0;
    let mut bytes_total: u64 = 0;

    #[derive(Serialize)]
    struct PlanLine<'a> {
        rel: &'a str,
        size: u64,
    }

    let iter = WalkDir::new(src_root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            if e.file_type().is_dir() {
                if let Some(n) = e.file_name().to_str() {
                    if matches!(n, ".Trash-1000" | "$RECYCLE.BIN" | "System Volume Information") {
                        return false;
                    }
                }
            }
            true
        });

    for entry in iter.flatten() {
        if entry.file_type().is_symlink() || !entry.file_type().is_file() {
            continue;
        }
        let rel_path = match entry.path().strip_prefix(src_root) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let rel_str = match rel_path.to_str() {
            Some(s) if !s.is_empty() => s,
            _ => continue,
        };
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        serde_json::to_writer(&mut writer, &PlanLine { rel: rel_str, size })
            .map_err(|e| format!("write_plan_failed: {}", e))?;
        writer
            .write_all(b"\n")
            .map_err(|e| format!("write_newline_failed: {}", e))?;
        files_total += 1;
        bytes_total = bytes_total.saturating_add(size);
    }

    writer.flush().map_err(|e| format!("flush_plan_failed: {}", e))?;
    Ok(UsbPlanResult {
        files_total,
        bytes_total,
    })
}

/// Clean app-managed 0-byte temp files (`__upload*`, `*.restore-tmp.*`), aged broken FLVs (>=24h),
/// and empty app-managed temp directories without touching user 0-byte files or user empty folders.
pub fn clean_empty_and_temp_tree(
    root_dir: &Path,
    max_entries: u64,
    max_seconds: f64,
    min_age_seconds: f64,
    clean_broken_flv: bool,
    clean_temp_dirs: bool,
) -> CleanTreeResult {
    if !root_dir.is_dir() {
        return CleanTreeResult::default();
    }
    let start = Instant::now();
    let now = SystemTime::now();
    let min_age_cutoff = now
        .checked_sub(Duration::from_secs_f64(min_age_seconds.max(0.0)))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let flv_cutoff = now
        .checked_sub(Duration::from_secs(86_400))
        .unwrap_or(SystemTime::UNIX_EPOCH);

    let mut res = CleanTreeResult::default();
    let excluded = [
        ".trash",
        ".thumbs",
        ".thumbnails",
        ".nas_meta",
        ".git",
        ".recycle",
        "@eaDir",
        "#recycle",
        ".naswebdav",
    ];

    let iter = WalkDir::new(root_dir)
        .follow_links(false)
        .contents_first(clean_temp_dirs);

    for entry_res in iter {
        if (max_entries > 0 && res.scanned >= max_entries)
            || (res.scanned & 63 == 0 && start.elapsed().as_secs_f64() >= max_seconds)
        {
            break;
        }
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if path == root_dir {
            continue;
        }
        if let Ok(rel) = path.strip_prefix(root_dir) {
            if rel.components().any(|c| {
                c.as_os_str()
                    .to_str()
                    .map_or(false, |s| excluded.contains(&s) || (!clean_broken_flv && s.starts_with('.')))
            }) {
                continue;
            }
        }

        res.scanned += 1;
        let fname = match entry.file_name().to_str() {
            Some(s) => s,
            None => continue,
        };

        if entry.file_type().is_file() {
            if fname.starts_with('.') {
                continue;
            }
            let lower = fname.to_ascii_lowercase();
            let is_broken_flv =
                clean_broken_flv && (lower.ends_with(".broken.flv") || lower.contains(".flv.broken"));
            if is_broken_flv {
                if let Ok(meta) = entry.metadata() {
                    if meta.modified().map(|m| m <= flv_cutoff).unwrap_or(false)
                        && fs::remove_file(path).is_ok()
                    {
                        res.deleted_broken_flv += 1;
                    }
                }
            } else if is_app_temp_name(fname) {
                if let Ok(meta) = entry.metadata() {
                    if meta.len() == 0
                        && meta.modified().map(|m| m <= min_age_cutoff).unwrap_or(false)
                        && fs::remove_file(path).is_ok()
                    {
                        res.deleted_files += 1;
                    }
                }
            }
        } else if clean_temp_dirs && entry.file_type().is_dir() && is_app_temp_name(fname) {
            if let Ok(meta) = entry.metadata() {
                if meta.modified().map(|m| m <= min_age_cutoff).unwrap_or(false) {
                    let is_empty = fs::read_dir(path).map(|mut rd| rd.next().is_none()).unwrap_or(false);
                    if is_empty && fs::remove_dir(path).is_ok() {
                        res.deleted_dirs += 1;
                    }
                }
            }
        }
    }
    res
}

/// Quét và xóa các tệp tạm 0-byte quá hạn (`__upload*`, `*.restore-tmp.*`) trên nhiều thư mục gốc
/// không dùng `os.walk` của Python, tôn trọng deadline `max_seconds` và `min_age_seconds`.
pub fn scrub_stale_zero_byte_files(
    roots: &[String],
    max_seconds: f64,
    min_age_seconds: f64,
) -> ScrubZeroResult {
    let start = Instant::now();
    let min_age_cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs_f64(min_age_seconds.max(0.0)))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let excluded = [
        ".thumbs",
        ".thumbnails",
        ".trash",
        ".nas_meta",
        ".git",
        ".recycle",
        "@eaDir",
        "#recycle",
    ];
    let mut seen = std::collections::HashSet::new();
    let mut res = ScrubZeroResult::default();

    for root_str in roots {
        if start.elapsed().as_secs_f64() >= max_seconds || root_str.is_empty() {
            break;
        }
        let root_path = Path::new(root_str);
        if !root_path.is_dir() {
            continue;
        }
        let Ok(real_root) = fs::canonicalize(root_path) else {
            continue;
        };
        if !seen.insert(real_root.clone()) {
            continue;
        }

        let iter = WalkDir::new(&real_root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                if e.depth() == 0 {
                    return true;
                }
                if e.file_type().is_dir() {
                    if let Some(name) = e.file_name().to_str() {
                        if name.starts_with('.') || excluded.contains(&name) {
                            return false;
                        }
                    }
                }
                true
            });

        for entry_res in iter {
            if (res.scanned & 31 == 0) && start.elapsed().as_secs_f64() >= max_seconds {
                break;
            }
            let Ok(entry) = entry_res else { continue };
            if !entry.file_type().is_file() {
                continue;
            }
            res.scanned += 1;
            let Some(fname) = entry.file_name().to_str() else { continue };
            if !is_app_temp_name(fname) {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if meta.len() == 0
                    && meta.modified().map(|m| m <= min_age_cutoff).unwrap_or(false)
                    && fs::remove_file(entry.path()).is_ok()
                {
                    res.removed += 1;
                }
            }
        }
    }
    res
}

#[cfg(unix)]
fn trashed_at_epoch_secs(meta: &fs::Metadata) -> Option<f64> {
    use std::os::unix::fs::MetadataExt;
    let m = meta.mtime() as f64 + (meta.mtime_nsec() as f64) * 1e-9;
    let c = meta.ctime() as f64 + (meta.ctime_nsec() as f64) * 1e-9;
    Some(m.max(c))
}

#[cfg(not(unix))]
fn trashed_at_epoch_secs(meta: &fs::Metadata) -> Option<f64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
}

/// Dọn `.trash/` quá hạn theo quy tắc `max(mtime, ctime)` (P1-6: thời điểm đưa vào thùng rác),
/// dùng `symlink_metadata` để không bao giờ đi xuyên symlink ra ngoài `.trash`.
pub fn clean_trash_dirs(trash_dirs: &[String], max_age_seconds: f64) -> u64 {
    let now_secs = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    let max_age = max_age_seconds.max(0.0);
    let mut deleted: u64 = 0;

    for dir_str in trash_dirs {
        if dir_str.is_empty() {
            continue;
        }
        let dir_path = Path::new(dir_str);
        if !dir_path.is_dir() {
            continue;
        }
        let Ok(rd) = fs::read_dir(dir_path) else {
            continue;
        };
        for entry_res in rd {
            let Ok(entry) = entry_res else { continue };
            let fpath = entry.path();
            let Ok(meta) = fs::symlink_metadata(&fpath) else {
                continue;
            };
            let Some(trashed_at) = trashed_at_epoch_secs(&meta) else {
                continue;
            };
            if (now_secs - trashed_at) > max_age {
                let removed = if meta.file_type().is_dir() {
                    fs::remove_dir_all(&fpath).is_ok()
                } else {
                    fs::remove_file(&fpath).is_ok()
                };
                if removed {
                    deleted += 1;
                }
            }
        }
    }
    deleted
}

/// Dọn các mục con cấp 1 quá hạn trong danh sách thư mục tạm (`_clean_managed_tmp_root`,
/// `_cleanup_stale_job_tmp`, `_cleanup_runtime_tmp_artifacts`).
pub fn clean_aged_shallow_entries(
    roots: &[String],
    max_seconds: f64,
    min_age_seconds: f64,
    exclude_paths: &[String],
    prefixes: &[String],
    dirs_only: bool,
) -> u64 {
    let start = Instant::now();
    let cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs_f64(min_age_seconds.max(0.0)))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let excluded: std::collections::HashSet<&str> =
        exclude_paths.iter().map(|s| s.as_str()).collect();
    let mut deleted: u64 = 0;

    for root_str in roots {
        if start.elapsed().as_secs_f64() >= max_seconds || root_str.is_empty() {
            break;
        }
        let root_path = Path::new(root_str);
        if !root_path.is_dir() {
            continue;
        }
        let Ok(rd) = fs::read_dir(root_path) else {
            continue;
        };
        for entry_res in rd {
            if start.elapsed().as_secs_f64() >= max_seconds {
                break;
            }
            let Ok(entry) = entry_res else { continue };
            let fname_os = entry.file_name();
            let Some(fname) = fname_os.to_str() else { continue };
            if !prefixes.is_empty() && !prefixes.iter().any(|p| fname.starts_with(p.as_str())) {
                continue;
            }
            let fpath = entry.path();
            if let Some(p_str) = fpath.to_str() {
                if excluded.contains(p_str) {
                    continue;
                }
            }
            let Ok(meta) = fs::symlink_metadata(&fpath) else {
                continue;
            };
            if dirs_only && !meta.file_type().is_dir() {
                continue;
            }
            let is_old = meta.modified().map(|m| m <= cutoff).unwrap_or(false);
            if !is_old {
                continue;
            }
            let ok = if meta.file_type().is_dir() {
                fs::remove_dir_all(&fpath).is_ok()
            } else {
                fs::remove_file(&fpath).is_ok()
            };
            if ok {
                deleted += 1;
            }
        }
    }
    deleted
}

/// Dọn nhanh file rác Livestream (`.tmpchunk`, `.ts` 0-byte, `/tmp/livestream_tmp_*.tmpchunk`, `/tmp/loop_*.py`)
/// và trả về tối đa 1 ứng viên `.ts` mồ côi (`> 1024B`, ngừng ghi `> 60s`) khi không có phiên ghi nào đang chạy.
pub fn clean_livestream_junk(
    livestream_dir: &Path,
    tmp_dir: &Path,
    active_paths: &[String],
    active_basenames: &[String],
) -> LivestreamJunkResult {
    let mut res = LivestreamJunkResult::default();
    let active_path_set: std::collections::HashSet<&str> =
        active_paths.iter().map(|s| s.as_str()).collect();
    let active_base_set: std::collections::HashSet<&str> =
        active_basenames.iter().map(|s| s.as_str()).collect();
    let can_remux_orphan = active_path_set.is_empty();
    let now = SystemTime::now();
    let ts_orphan_cutoff = now
        .checked_sub(Duration::from_secs(60))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let loop_py_cutoff = now
        .checked_sub(Duration::from_secs(3600))
        .unwrap_or(SystemTime::UNIX_EPOCH);

    if livestream_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(livestream_dir) {
            for entry_res in rd {
                let Ok(entry) = entry_res else { continue };
                let fpath = entry.path();
                let Ok(ft) = entry.file_type() else { continue };
                if !ft.is_file() {
                    continue;
                }
                let Some(fname) = entry.file_name().to_str().map(|s| s.to_string()) else {
                    continue;
                };
                let Some(fpath_str) = fpath.to_str() else { continue };
                if fname.ends_with(".tmpchunk") {
                    if !active_path_set.contains(fpath_str) && fs::remove_file(&fpath).is_ok() {
                        res.removed += 1;
                    }
                    continue;
                }
                if fname.ends_with(".ts") && !active_path_set.contains(fpath_str) {
                    if let Ok(meta) = entry.metadata() {
                        let fsize = meta.len();
                        if fsize == 0 {
                            if fs::remove_file(&fpath).is_ok() {
                                res.removed += 1;
                            }
                        } else if fsize > 1024
                            && can_remux_orphan
                            && res.orphan_ts_candidate.is_none()
                            && meta.modified().map(|m| m <= ts_orphan_cutoff).unwrap_or(false)
                        {
                            res.orphan_ts_candidate = Some(fpath_str.to_string());
                        }
                    }
                }
            }
        }
    }

    if tmp_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(tmp_dir) {
            for entry_res in rd {
                let Ok(entry) = entry_res else { continue };
                let Ok(ft) = entry.file_type() else { continue };
                if !ft.is_file() {
                    continue;
                }
                let fname_os = entry.file_name();
                let Some(fname) = fname_os.to_str() else { continue };
                let fpath = entry.path();
                if fname.starts_with("livestream_tmp_") && fname.ends_with(".tmpchunk") {
                    let orig = fname
                        .trim_start_matches("livestream_tmp_")
                        .trim_end_matches(".tmpchunk");
                    if !active_base_set.contains(orig) && fs::remove_file(&fpath).is_ok() {
                        res.removed += 1;
                    }
                } else if fname.starts_with("loop_") && fname.ends_with(".py") {
                    if entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .map(|m| m <= loop_py_cutoff)
                        .unwrap_or(false)
                        && fs::remove_file(&fpath).is_ok()
                    {
                        res.removed += 1;
                    }
                }
            }
        }
    }

    res
}

/// Trả về kích thước lớn nhất của tệp thường bắt đầu bằng `prefix` trong `dir_path` (dùng cho stall detector Livestream).
pub fn max_prefix_file_size(dir_path: &Path, prefix: &str) -> u64 {
    if prefix.is_empty() || !dir_path.is_dir() {
        return 0;
    }
    let Ok(rd) = fs::read_dir(dir_path) else {
        return 0;
    };
    let mut best: u64 = 0;
    for entry_res in rd {
        let Ok(entry) = entry_res else { continue };
        let fname = entry.file_name();
        let Some(name_str) = fname.to_str() else { continue };
        if !name_str.starts_with(prefix) {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_file() {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.len() > best {
                best = meta.len();
            }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn test_dir_usage_and_broken_mp4_scan() {
        let tmp = std::env::temp_dir().join(format!("fs_scan_p4_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join(".thumbnails")).unwrap();
        fs::create_dir_all(tmp.join("_broken_quarantine_20261120")).unwrap();
        fs::create_dir_all(tmp.join("sub")).unwrap();

        fs::write(tmp.join("a.txt"), vec![0u8; 100]).unwrap();
        fs::write(tmp.join("sub").join("bad.mp4"), b"not a valid mp4").unwrap();
        // Bị bỏ qua bởi filter
        fs::write(tmp.join(".thumbnails").join("skip.jpg"), vec![0u8; 999]).unwrap();
        fs::write(
            tmp.join("_broken_quarantine_20261120").join("old.mp4"),
            b"bad",
        )
        .unwrap();

        let usage = compute_dir_usage(&tmp, 1000, 5.0);
        assert!(!usage.partial);
        assert_eq!(usage.count, 3); // a.txt + bad.mp4 + old.mp4 (khong tinh .thumbnails)
        assert_eq!(usage.total, 100 + 15 + 3);

        let broken = scan_broken_mp4_candidates(&tmp, 2);
        assert_eq!(broken.total_scanned, 1);
        assert_eq!(broken.suspect_files.len(), 1);
        assert!(broken.suspect_files[0].ends_with("bad.mp4"));

        let empty = tmp.join("empty");
        fs::create_dir_all(empty.join("sub")).unwrap();
        let timed_out = compute_dir_usage(&empty, 1000, -1.0);
        assert!(timed_out.partial);
        assert_eq!(timed_out.count, 0);

        for i in 0..270 {
            fs::write(tmp.join("sub").join(format!("bad_{i}.MP4")), b"bad").unwrap();
        }
        let sequential = scan_broken_mp4_candidates(&tmp, 1);
        let parallel = scan_broken_mp4_candidates(&tmp, 2);
        assert_eq!(parallel.total_scanned, 271);
        assert_eq!(parallel.suspect_files, sequential.suspect_files);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_scrub_zero_byte_and_trash_and_livestream_junk() {
        let tmp = std::env::temp_dir().join(format!("fs_scan_p5_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("data").join("sub")).unwrap();
        fs::create_dir_all(tmp.join("trash")).unwrap();
        fs::create_dir_all(tmp.join("live")).unwrap();
        fs::create_dir_all(tmp.join("ltmp")).unwrap();

        let temp_zero = tmp.join("data").join("sub").join("__upload_abc.tmp");
        let user_zero = tmp.join("data").join("sub").join("empty_keep.txt");
        fs::write(&temp_zero, b"").unwrap();
        fs::write(&user_zero, b"").unwrap();

        let scrub = scrub_stale_zero_byte_files(
            &[tmp.join("data").to_string_lossy().to_string()],
            5.0,
            0.0,
        );
        assert_eq!(scrub.removed, 1);
        assert!(!temp_zero.exists());
        assert!(user_zero.exists());

        let trash_item = tmp.join("trash").join("old_doc.txt");
        fs::write(&trash_item, b"bye").unwrap();
        let f_tr = fs::File::options().write(true).open(&trash_item).unwrap();
        f_tr.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000))
            .unwrap();
        drop(f_tr);
        assert_eq!(
            clean_trash_dirs(&[tmp.join("trash").to_string_lossy().to_string()], 60.0),
            1
        );
        assert!(!trash_item.exists());

        // Active livestream junk vs inactive junk
        let active_chunk = tmp.join("live").join("active.tmpchunk");
        let stale_chunk = tmp.join("live").join("stale.tmpchunk");
        let zero_ts = tmp.join("live").join("zero.ts");
        let good_mp4 = tmp.join("live").join("tiktok_user1_20261202.mp4");
        fs::write(&active_chunk, b"123").unwrap();
        fs::write(&stale_chunk, b"123").unwrap();
        fs::write(&zero_ts, b"").unwrap();
        fs::write(&good_mp4, vec![7u8; 4096]).unwrap();
        fs::write(tmp.join("ltmp").join("livestream_tmp_gone.tmpchunk"), b"x").unwrap();

        assert_eq!(max_prefix_file_size(&tmp.join("live"), "tiktok_user1_"), 4096);
        let lj = clean_livestream_junk(
            &tmp.join("live"),
            &tmp.join("ltmp"),
            &[active_chunk.to_string_lossy().to_string()],
            &["active.tmpchunk".to_string()],
        );
        assert_eq!(lj.removed, 3);
        assert!(active_chunk.exists());
        assert!(!stale_chunk.exists());
        assert!(!zero_ts.exists());

        let _ = fs::remove_dir_all(&tmp);
    }
}
