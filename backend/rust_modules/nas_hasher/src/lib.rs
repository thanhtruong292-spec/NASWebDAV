use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int, c_ulonglong};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::OnceLock;

pub mod archive_worker;
pub mod duplicates;
pub mod exif_reader;
pub mod fs_scanner;
pub mod image_thumb;
pub mod media_header_parser;
pub mod mp4_parser;
pub mod sys_monitor;
pub mod thumb_checker;
pub mod tiktok_parser;
pub mod ts_merger;
pub mod usb_importer;
pub mod usb_session;
pub use archive_worker::{
    create_private_backup_tar_gz, create_zip_from_dir, extract_tar_batch_safe, extract_tar_safe,
    extract_zip_safe, BackupInputEntry, BackupSkippedEntry, PrivateBackupResult, TarBatchItem,
    TarBatchResult, ZipCreateResult, ZipExtractResult,
};
pub use duplicates::{
    batch_md5_1mb_parallel, compute_md5_1mb_path, compute_sha256_path, find_duplicates_from_catalogue,
    find_duplicates_in_dir,
    find_duplicates_in_dir_with_cache, find_duplicates_in_dir_with_progress,
};
pub use exif_reader::{read_batch_exif, read_image_exif, ExifMetadata};
pub use fs_scanner::{
    build_usb_import_plan, clean_aged_shallow_entries, clean_empty_and_temp_tree,
    clean_livestream_junk, clean_trash_dirs, compute_dir_usage, max_prefix_file_size,
    scan_broken_mp4_candidates, scrub_stale_zero_byte_files, BrokenMp4ScanResult, CleanTreeResult,
    DirUsageResult, LivestreamJunkResult, ScrubZeroResult, UsbPlanResult,
};
pub use image_thumb::{
    compute_batch_ahash, compute_frame_brightness, compute_image_ahash, generate_image_thumbnail,
    hamming_distance,
};
pub use media_header_parser::{
    parse_ebml_header, parse_flv_header, parse_media_header, parse_mpegts_header, MediaHeaderInfo,
};
pub use mp4_parser::{parse_mp4_header, Mp4HeaderInfo};
pub use thumb_checker::{
    check_thumbs_exists_batch, filter_needs_thumb_flags, publish_image_thumb,
    PublishImageThumbResult, ThumbExistsBatchResult,
};
pub use tiktok_parser::{
    eval_tiktok_watch_batch, eval_tiktok_watch_html, extract_tiktok_live_media_urls_scoped,
    parse_tiktok_live_room_state, tiktok_sigi_object_slice, TikTokRoomState, TikTokWatchBatchItem,
    TikTokWatchEvalResult,
};
pub use sys_monitor::{
    collect_sys_snapshot, list_proc_group_members, parse_smartctl_output, probe_system_health,
    query_cpu_temp_mc, query_hdd_idle_seconds, reclaim_resources, ReclaimReport, SmartParsedInfo,
    SysSnapshot, SystemHealthProbe, TopProcessEntry,
};
pub use ts_merger::{merge_ts_segments, MergeResult};
pub use usb_importer::{fast_copy_file, FastCopyResult, ProgressCallback};

/// Chặn mọi panic vượt biên C-ABI sang Python ctypes (tránh UB/crash toàn bộ Flask).
#[inline]
fn ffi_guard<T, F: FnOnce() -> T>(fallback: T, f: F) -> T {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(fallback)
}

/// Tái sử dụng Rayon ThreadPool theo số luồng (1..=8), tránh spawn/teardown OS thread mỗi lần gọi FFI.
pub(crate) fn shared_rayon_pool(threads: usize) -> Option<&'static rayon::ThreadPool> {
    const INIT: OnceLock<Option<rayon::ThreadPool>> = OnceLock::new();
    static POOLS: [OnceLock<Option<rayon::ThreadPool>>; 8] = [INIT; 8];
    let n = threads.clamp(1, 8);
    POOLS[n - 1]
        .get_or_init(|| rayon::ThreadPoolBuilder::new().num_threads(n).build().ok())
        .as_ref()
}

/// Băm SHA256 toàn bộ file (chuẩn C-ABI).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_sha256(
    path_ptr: *const c_char,
    out_hex: *mut c_char,
) -> c_int {
    ffi_guard(-1, || {
        if path_ptr.is_null() || out_hex.is_null() {
            return -2;
        }
        let c_str = match CStr::from_ptr(path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return -1,
        };
        let path = Path::new(c_str);
        if !path.is_file() {
            return -1;
        }
        let hex_str = match compute_sha256_path(path) {
            Ok(h) => h,
            Err(_) => return -1,
        };
        let bytes = hex_str.as_bytes();
        if bytes.len() < 64 {
            return -1;
        }
        for i in 0..64 {
            *out_hex.add(i) = bytes[i] as c_char;
        }
        *out_hex.add(64) = 0;
        0
    })
}

/// Băm MD5 của tối đa 1MB đầu tiên (chuẩn C-ABI).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_md5_1mb(
    path_ptr: *const c_char,
    out_hex: *mut c_char,
) -> c_int {
    ffi_guard(-1, || {
        if path_ptr.is_null() || out_hex.is_null() {
            return -2;
        }
        let c_str = match CStr::from_ptr(path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return -1,
        };
        let path = Path::new(c_str);
        if !path.is_file() {
            return -1;
        }
        let hex_str = match compute_md5_1mb_path(path) {
            Ok(h) => h,
            Err(_) => return -1,
        };
        let bytes = hex_str.as_bytes();
        if bytes.len() < 32 {
            return -1;
        }
        for i in 0..32 {
            *out_hex.add(i) = bytes[i] as c_char;
        }
        *out_hex.add(32) = 0;
        0
    })
}

/// C-ABI: Băm MD5 1MB song song đa luồng (rayon).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_batch_md5_1mb_json(
    items_json_ptr: *const c_char,
    workers: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if items_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let items_str = match CStr::from_ptr(items_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let items: Vec<(String, String)> = match serde_json::from_str(items_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let result_map = batch_md5_1mb_parallel(&items, workers.max(1) as usize);
        let json = match serde_json::to_string(&result_map) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Quét tệp trùng lặp 3 tầng đa luồng (Size -> Partial MD5 1MB -> Full SHA-256).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_find_duplicates_json(
    root_dir_ptr: *const c_char,
    min_size: c_ulonglong,
    workers: c_int,
    limit: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if root_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let root_dir = match CStr::from_ptr(root_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let report = match find_duplicates_in_dir(
            root_dir,
            min_size as u64,
            workers.max(1) as usize,
            limit.max(0) as usize,
        ) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&report) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

pub type DupProgressCallback = extern "C" fn(
    c_int,
    c_ulonglong,
    c_ulonglong,
    c_ulonglong,
    *const c_char,
) -> c_int;

/// C-ABI: Quét tệp trùng lặp 3 tầng có progress callback thời gian thực & hỗ trợ hủy tức thì.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_find_duplicates_progress_json(
    root_dir_ptr: *const c_char,
    min_size: c_ulonglong,
    workers: c_int,
    limit: c_int,
    progress_cb: Option<DupProgressCallback>,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if root_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let root_dir = match CStr::from_ptr(root_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let cb_wrapper = move |stage: i32, done: u64, total: u64, extra: u64, rel: &str| -> bool {
            if let Some(f) = progress_cb {
                let safe_rel = rel.replace('\0', "");
                if let Ok(cs) = CString::new(safe_rel) {
                    return f(
                        stage as c_int,
                        done as c_ulonglong,
                        total as c_ulonglong,
                        extra as c_ulonglong,
                        cs.as_ptr(),
                    ) != 0;
                }
            }
            false
        };
        let cb_opt: Option<&(dyn Fn(i32, u64, u64, u64, &str) -> bool + Sync)> = if progress_cb.is_some() {
            Some(&cb_wrapper)
        } else {
            None
        };
        let report = match find_duplicates_in_dir_with_progress(
            root_dir,
            min_size as u64,
            workers.max(1) as usize,
            limit.max(0) as usize,
            cb_opt,
        ) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&report) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Quét tệp trùng lặp 3 tầng (64KB đầu+cuối + SHA-256) hỗ trợ cache TSV + progress callback + hủy tức thì.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_find_duplicates_cached_json(
    root_dir_ptr: *const c_char,
    min_size: c_ulonglong,
    workers: c_int,
    limit: c_int,
    cache_in_ptr: *const c_char,
    cache_out_ptr: *const c_char,
    progress_cb: Option<DupProgressCallback>,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if root_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let root_dir = match CStr::from_ptr(root_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let cache_in = if cache_in_ptr.is_null() {
            None
        } else {
            CStr::from_ptr(cache_in_ptr).to_str().ok().filter(|s| !s.is_empty())
        };
        let cache_out = if cache_out_ptr.is_null() {
            None
        } else {
            CStr::from_ptr(cache_out_ptr).to_str().ok().filter(|s| !s.is_empty())
        };
        let cb_wrapper = move |stage: i32, done: u64, total: u64, extra: u64, rel: &str| -> bool {
            if let Some(f) = progress_cb {
                let safe_rel = rel.replace('\0', "");
                if let Ok(cs) = CString::new(safe_rel) {
                    return f(
                        stage as c_int,
                        done as c_ulonglong,
                        total as c_ulonglong,
                        extra as c_ulonglong,
                        cs.as_ptr(),
                    ) != 0;
                }
            }
            false
        };
        let cb_opt: Option<&(dyn Fn(i32, u64, u64, u64, &str) -> bool + Sync)> = if progress_cb.is_some() {
            Some(&cb_wrapper)
        } else {
            None
        };
        let report = match find_duplicates_in_dir_with_cache(
            root_dir,
            min_size as u64,
            workers.max(1) as usize,
            limit.max(0) as usize,
            cache_in,
            cache_out,
            cb_opt,
        ) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&report) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Đọc trực tiếp header MP4/MOV/M4V (moov/mvhd/tkhd/stsd) không cần ffprobe.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_parse_mp4_json(path_ptr: *const c_char) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if path_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let path_str = match CStr::from_ptr(path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let info = match parse_mp4_header(Path::new(path_str)) {
            Ok(i) => i,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&info) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Tạo thumbnail JPEG bằng Rust + ARM64 NEON SIMD (`fast_image_resize` + `zune-jpeg`).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_generate_thumb(
    src_ptr: *const c_char,
    dst_ptr: *const c_char,
    max_size: c_int,
    quality: c_int,
) -> c_int {
    ffi_guard(-1, || {
        if src_ptr.is_null() || dst_ptr.is_null() || max_size <= 0 {
            return -1;
        }
        let src_str = match CStr::from_ptr(src_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return -2,
        };
        let dst_str = match CStr::from_ptr(dst_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return -2,
        };
        let q = quality.clamp(1, 100) as u8;
        match generate_image_thumbnail(Path::new(src_str), Path::new(dst_str), max_size as u32, q) {
            Ok(_) => 0,
            Err(_) => -3,
        }
    })
}

/// C-ABI: Tính độ sáng trung bình (0.0..=255.0) của ảnh JPEG/PNG.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_frame_brightness(img_ptr: *const c_char) -> f64 {
    ffi_guard(-1.0, || {
        if img_ptr.is_null() {
            return -1.0;
        }
        let img_str = match CStr::from_ptr(img_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return -1.0,
        };
        match compute_frame_brightness(Path::new(img_str)) {
            Ok(b) => b,
            Err(_) => -1.0,
        }
    })
}

/// C-ABI: Tính aHash 64-bit (16 ký tự hex) cho 1 file ảnh.
/// Buffer `out_hex` phải có dung lượng >= 17 bytes (16 hex + \0).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_ahash(
    img_ptr: *const c_char,
    out_hex: *mut c_char,
) -> c_int {
    ffi_guard(-1, || {
        if img_ptr.is_null() || out_hex.is_null() {
            return -2;
        }
        let img_str = match CStr::from_ptr(img_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return -1,
        };
        let hash = match compute_image_ahash(Path::new(img_str)) {
            Ok(h) => h,
            Err(_) => return -1,
        };
        let bytes = hash.as_bytes();
        if bytes.len() != 16 {
            return -1;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_hex as *mut u8, 16);
        *out_hex.add(16) = 0;
        0
    })
}

/// C-ABI: Tính batch aHash đa luồng (Rayon) từ mảng JSON các đường dẫn ảnh.
/// Trả về chuỗi JSON: {"/path/1": "0123456789abcdef", "/path/2": null, ...}
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_batch_ahash_json(
    paths_json_ptr: *const c_char,
    workers: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if paths_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let json_str = match CStr::from_ptr(paths_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let paths: Vec<String> = match serde_json::from_str(json_str) {
            Ok(p) => p,
            Err(_) => return std::ptr::null_mut(),
        };
        let results = compute_batch_ahash(&paths, workers.max(1) as usize);
        let mut map = std::collections::BTreeMap::new();
        for (p, h) in results {
            map.insert(p, h);
        }
        let out_json = match serde_json::to_string(&map) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(out_json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Trích xuất siêu dữ liệu EXIF (ngày chụp, camera, GPS, orientation) cho 1 ảnh.
/// Trả về chuỗi JSON ExifMetadata hoặc null nếu không có EXIF hoặc lỗi.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_read_exif_json(path_ptr: *const c_char) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if path_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let path_str = match CStr::from_ptr(path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let meta = match read_image_exif(Path::new(path_str)) {
            Ok(m) => m,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&meta) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Trích xuất EXIF đa luồng (Rayon) từ mảng JSON các đường dẫn ảnh.
/// Trả về chuỗi JSON: {"/path/1.jpg": {...}, "/path/2.jpg": null, ...}
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_read_batch_exif_json(
    paths_json_ptr: *const c_char,
    workers: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if paths_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let json_str = match CStr::from_ptr(paths_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let paths: Vec<String> = match serde_json::from_str(json_str) {
            Ok(p) => p,
            Err(_) => return std::ptr::null_mut(),
        };
        let results = read_batch_exif(&paths, workers.max(1) as usize);
        let mut map = std::collections::BTreeMap::new();
        for (p, m) in results {
            map.insert(p, m);
        }
        let out_json = match serde_json::to_string(&map) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(out_json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Giải nén an toàn file ZIP bằng Rust chống Zip-Slip và Symlink traversal.
/// Trả về JSON: {"files_extracted": N, "bytes_extracted": B} hoặc null nếu lỗi.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_extract_zip_json(
    archive_ptr: *const c_char,
    dest_ptr: *const c_char,
) -> *mut c_char {
    nas_hasher_extract_zip_progress_json(archive_ptr, dest_ptr, None)
}

#[no_mangle]
pub unsafe extern "C" fn nas_hasher_extract_zip_progress_json(
    archive_ptr: *const c_char,
    dest_ptr: *const c_char,
    progress: Option<extern "C" fn(u64)>,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if archive_ptr.is_null() || dest_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let archive_str = match CStr::from_ptr(archive_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dest_str = match CStr::from_ptr(dest_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = match archive_worker::extract_zip_with_progress(Path::new(archive_str), Path::new(dest_str), |bytes| {
            if let Some(callback) = progress {
                callback(bytes);
            }
        }) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Nén một thư mục thành file ZIP bằng thuật toán Deflate tốc độ cao.
/// Trả về JSON: {"files_compressed": N, "total_bytes": B, "zip_size": Z} hoặc null nếu lỗi.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_create_zip_json(
    src_dir_ptr: *const c_char,
    dst_zip_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if src_dir_ptr.is_null() || dst_zip_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let src_str = match CStr::from_ptr(src_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dst_str = match CStr::from_ptr(dst_zip_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = match create_zip_from_dir(Path::new(src_str), Path::new(dst_str)) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Nối các file segment quay màn hình `part_000000.ts`.. thành 1 file `.ts` (zero-copy kernel `copy_file_range`).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_merge_ts_segments_json(
    segments_dir_ptr: *const c_char,
    total: c_int,
    out_path_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if segments_dir_ptr.is_null() || out_path_ptr.is_null() || total < 0 {
            return std::ptr::null_mut();
        }
        let seg_str = match CStr::from_ptr(segments_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let out_str = match CStr::from_ptr(out_path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = match merge_ts_segments(Path::new(seg_str), total as usize, Path::new(out_str)) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Sao chép tệp siêu tốc cho USB Import (kernel `copy_file_range` zero-copy hoặc buffer 512KB + SHA-256).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_fast_copy_file_json(
    src_ptr: *const c_char,
    dst_ptr: *const c_char,
    compute_sha256: c_int,
    progress_cb: Option<ProgressCallback>,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if src_ptr.is_null() || dst_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let src_str = match CStr::from_ptr(src_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dst_str = match CStr::from_ptr(dst_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = match fast_copy_file(
            Path::new(src_str),
            Path::new(dst_str),
            compute_sha256 != 0,
            progress_cb,
        ) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Giải nén `.tar` / `.tar.gz` / `.tgz` an toàn chống Tar-Slip & Symlink/Hardlink traversal.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_extract_tar_json(
    archive_path_ptr: *const c_char,
    dest_dir_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if archive_path_ptr.is_null() || dest_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let arch_str = match CStr::from_ptr(archive_path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dest_str = match CStr::from_ptr(dest_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match extract_tar_safe(Path::new(arch_str), Path::new(dest_str)) {
            Ok(r) => serde_json::json!({
                "ok": true,
                "files_extracted": r.files_extracted,
                "bytes_extracted": r.bytes_extracted
            })
            .to_string(),
            Err(err_msg) => serde_json::json!({
                "ok": false,
                "error": err_msg
            })
            .to_string(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Giải nén `.tar` batch và tính SHA256 song song cho AutoBackup stream.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_extract_tar_batch_json(
    archive_path_ptr: *const c_char,
    dest_dir_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if archive_path_ptr.is_null() || dest_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let arch_str = match CStr::from_ptr(archive_path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dest_str = match CStr::from_ptr(dest_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match extract_tar_batch_safe(Path::new(arch_str), Path::new(dest_str)) {
            Ok(r) => serde_json::to_string(&r).unwrap_or_else(|_| "{\"ok\":false}".to_string()),
            Err(err_msg) => serde_json::json!({
                "ok": false,
                "error": err_msg,
                "files_extracted": 0,
                "bytes_extracted": 0,
                "items": []
            })
            .to_string(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Phân tích header đa định dạng (MP4/MOV/M4V + MKV/WebM EBML + FLV) không fork `ffprobe`.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_parse_media_header_json(
    path_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if path_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let path_str = match CStr::from_ptr(path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let info = match parse_media_header(Path::new(path_str)) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&info) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Tính nhanh dung lượng thư mục (dừng sớm theo `max_files` và `max_seconds`, bỏ qua `.nas_meta/.thumbnails/@eaDir`).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_dir_usage_json(
    path_ptr: *const c_char,
    max_files: c_ulonglong,
    max_seconds: f64,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if path_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let path_str = match CStr::from_ptr(path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = compute_dir_usage(Path::new(path_str), max_files as u64, max_seconds);
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Quét thư mục song song bằng Rust `walkdir` + `rayon` + `mp4_parser` tìm các file `.mp4` nghi ngờ hỏng.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_scan_broken_mp4_json(
    scan_dir_ptr: *const c_char,
    workers: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if scan_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let dir_str = match CStr::from_ptr(scan_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = scan_broken_mp4_candidates(Path::new(dir_str), workers.max(1) as usize);
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Kiểm tra batch `/api/thumb/exists` song song đa luồng (Rayon + `stat` + Linux `getxattr` + SHA-256).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_check_thumbs_exists_json(
    base_real_ptr: *const c_char,
    thumb_dir_ptr: *const c_char,
    min_size: c_ulonglong,
    items_json_ptr: *const c_char,
    workers: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if base_real_ptr.is_null() || thumb_dir_ptr.is_null() || items_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let base_real = match CStr::from_ptr(base_real_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let thumb_dir = match CStr::from_ptr(thumb_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let items_str = match CStr::from_ptr(items_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let items: Vec<(String, String)> = match serde_json::from_str(items_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = check_thumbs_exists_batch(
            base_real,
            thumb_dir,
            min_size as u64,
            &items,
            workers.max(1) as usize,
        );
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Lọc nhanh trang 512 tệp của `_thumbnail_generator` trả về mảng cờ `[1, 0, ...]` (`1` = cần tạo thumb).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_filter_needs_thumb_json(
    base_real_ptr: *const c_char,
    thumb_dir_ptr: *const c_char,
    min_size: c_ulonglong,
    rels_json_ptr: *const c_char,
    workers: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if base_real_ptr.is_null() || thumb_dir_ptr.is_null() || rels_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let base_real = match CStr::from_ptr(base_real_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let thumb_dir = match CStr::from_ptr(thumb_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let rels_str = match CStr::from_ptr(rels_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let rels: Vec<String> = match serde_json::from_str(rels_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let flags = filter_needs_thumb_flags(
            base_real,
            thumb_dir,
            min_size as u64,
            &rels,
            workers.max(1) as usize,
        );
        let json = match serde_json::to_string(&flags) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Tạo và xuất bản nguyên tử thumbnail ảnh kèm lọc HEIF magic + gắn xattr `user.nas_source_version`.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_publish_image_thumb_json(
    src_ptr: *const c_char,
    dst_ptr: *const c_char,
    max_size: c_int,
    quality: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if src_ptr.is_null() || dst_ptr.is_null() || max_size <= 0 {
            return std::ptr::null_mut();
        }
        let src = match CStr::from_ptr(src_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dst = match CStr::from_ptr(dst_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = publish_image_thumb(
            Path::new(src),
            Path::new(dst),
            max_size as u32,
            quality.clamp(1, 100) as u8,
        );
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Bóc tách danh sách URL media TikTok Live theo đúng `room_id` không cấp phát rác Python.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_extract_tiktok_urls_json(
    html_ptr: *const c_char,
    room_id_ptr: *const c_char,
    html_cap: c_ulonglong,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if html_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let html = match CStr::from_ptr(html_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let room_id = if room_id_ptr.is_null() {
            ""
        } else {
            CStr::from_ptr(room_id_ptr).to_str().unwrap_or("")
        };
        let urls = extract_tiktok_live_media_urls_scoped(html, room_id, html_cap as usize);
        let json = match serde_json::to_string(&urls) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Bóc tách trạng thái phòng TikTok Live (`is_live`, `room_id`, `status`, `detail`) từ HTML.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_parse_tiktok_room_json(
    html_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if html_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let html = match CStr::from_ptr(html_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let state = parse_tiktok_live_room_state(html);
        let json = match serde_json::to_string(&state) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Tạo file kế hoạch copy USB JSONL bằng `walkdir` zero-GIL.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_build_usb_plan_json(
    src_root_ptr: *const c_char,
    out_plan_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if src_root_ptr.is_null() || out_plan_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let src_root = match CStr::from_ptr(src_root_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let out_plan = match CStr::from_ptr(out_plan_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = match build_usb_import_plan(Path::new(src_root), Path::new(out_plan)) {
            Ok(r) => r,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Dọn tệp tạm 0-byte (`__upload*`, `.restore-tmp.`), FLV hỏng cũ và thư mục tạm rỗng bằng `walkdir`.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_clean_temp_tree_json(
    root_dir_ptr: *const c_char,
    max_entries: c_ulonglong,
    max_seconds: f64,
    min_age_seconds: f64,
    clean_broken_flv: c_int,
    clean_temp_dirs: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if root_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let root_dir = match CStr::from_ptr(root_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = clean_empty_and_temp_tree(
            Path::new(root_dir),
            max_entries as u64,
            max_seconds,
            min_age_seconds,
            clean_broken_flv != 0,
            clean_temp_dirs != 0,
        );
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Chụp nhanh trạng thái hệ thống Linux (`/proc`, `/sys`, PWM, băng thông, top tiến trình, `hdd_idle_seconds`) không `sleep`.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_sys_snapshot_json(
    include_top_procs: c_int,
    top_n: c_int,
    target_block_dev_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        let dev = if target_block_dev_ptr.is_null() {
            "/dev/sda"
        } else {
            CStr::from_ptr(target_block_dev_ptr).to_str().unwrap_or("/dev/sda")
        };
        let snap = match collect_sys_snapshot(
            include_top_procs != 0,
            top_n.max(1) as usize,
            dev,
        ) {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&snap) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Trả về số giây ổ cứng không phát sinh sector I/O nào (đọc từ `/sys/class/block/<dev>/stat`, không đánh thức đĩa).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_hdd_idle_seconds(
    target_block_dev_ptr: *const c_char,
) -> c_ulonglong {
    ffi_guard(0, || {
        let dev = if target_block_dev_ptr.is_null() {
            "/dev/sda"
        } else {
            CStr::from_ptr(target_block_dev_ptr).to_str().unwrap_or("/dev/sda")
        };
        query_hdd_idle_seconds(dev) as c_ulonglong
    })
}

/// C-ABI: Dọn tiến trình treo mồ côi & file rác `/tmp` bằng Rust thuần, không xóa VFS cache.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_reclaim_resources_json(
    tmp_dir_ptr: *const c_char,
    emergency_drop_mb: c_ulonglong,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        let tmp_dir = if tmp_dir_ptr.is_null() {
            "/tmp"
        } else {
            CStr::from_ptr(tmp_dir_ptr).to_str().unwrap_or("/tmp")
        };
        let rep = reclaim_resources(tmp_dir, emergency_drop_mb as u64);
        let json = match serde_json::to_string(&rep) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Bóc tách kết quả `smartctl` (hỗ trợ STANDBY/SLEEP + đối chiếu Serial).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_parse_smart_json(
    raw_ptr: *const c_char,
    serial_hints_json_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if raw_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let raw = match CStr::from_ptr(raw_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let hints: Vec<String> = if serial_hints_json_ptr.is_null() {
            Vec::new()
        } else {
            CStr::from_ptr(serial_hints_json_ptr)
                .to_str()
                .ok()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default()
        };
        let parsed = parse_smartctl_output(raw, &hints);
        let json = match serde_json::to_string(&parsed) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Đọc nhiệt độ CPU millidegree Celsius trực tiếp từ sysfs (trả về -1 nếu không có).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_cpu_temp_mc() -> c_int {
    ffi_guard(-1, || query_cpu_temp_mc() as c_int)
}

/// C-ABI: Kiểm tra nhanh sức khỏe hệ thống (`tailscaled`, `nginx`, mount HDD, IPv4 `eth0`) không fork.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_system_health_probe_json(
    hdd_mount_ptr: *const c_char,
    net_iface_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        let hdd_mount = if hdd_mount_ptr.is_null() {
            "/srv/dev-disk-by-label-data"
        } else {
            CStr::from_ptr(hdd_mount_ptr)
                .to_str()
                .unwrap_or("/srv/dev-disk-by-label-data")
        };
        let net_iface = if net_iface_ptr.is_null() {
            "eth0"
        } else {
            CStr::from_ptr(net_iface_ptr).to_str().unwrap_or("eth0")
        };
        let probe = match probe_system_health(hdd_mount, net_iface) {
            Ok(p) => p,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&probe) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Liệt kê các tiến trình còn sống thuộc `pgid` (`[[pid, ppid], ...]`).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_proc_group_members_json(pgid: c_int) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        let members = match list_proc_group_members(pgid as i32) {
            Ok(m) => m,
            Err(_) => return std::ptr::null_mut(),
        };
        let json = match serde_json::to_string(&members) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Quét và xóa file tạm 0-byte quá hạn trên danh sách thư mục gốc.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_scrub_zero_byte_json(
    roots_json_ptr: *const c_char,
    max_seconds: f64,
    min_age_seconds: f64,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if roots_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let roots_str = match CStr::from_ptr(roots_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let roots: Vec<String> = match serde_json::from_str(roots_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = scrub_stale_zero_byte_files(&roots, max_seconds, min_age_seconds);
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Dọn `.trash/` quá hạn theo `max(mtime, ctime)` (P1-6).
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_clean_trash_json(
    trash_dirs_json_ptr: *const c_char,
    max_age_seconds: f64,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if trash_dirs_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let dirs_str = match CStr::from_ptr(trash_dirs_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let dirs: Vec<String> = match serde_json::from_str(dirs_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let deleted = clean_trash_dirs(&dirs, max_age_seconds);
        let json = serde_json::json!({ "deleted": deleted }).to_string();
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Dọn nhanh các mục con cấp 1 quá hạn trong danh sách thư mục tạm.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_clean_shallow_tmp_json(
    roots_json_ptr: *const c_char,
    max_seconds: f64,
    min_age_seconds: f64,
    exclude_json_ptr: *const c_char,
    prefixes_json_ptr: *const c_char,
    dirs_only: c_int,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if roots_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let roots: Vec<String> = CStr::from_ptr(roots_json_ptr)
            .to_str()
            .ok()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        let excludes: Vec<String> = if exclude_json_ptr.is_null() {
            Vec::new()
        } else {
            CStr::from_ptr(exclude_json_ptr)
                .to_str()
                .ok()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default()
        };
        let prefixes: Vec<String> = if prefixes_json_ptr.is_null() {
            Vec::new()
        } else {
            CStr::from_ptr(prefixes_json_ptr)
                .to_str()
                .ok()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default()
        };
        let deleted = clean_aged_shallow_entries(
            &roots,
            max_seconds,
            min_age_seconds,
            &excludes,
            &prefixes,
            dirs_only != 0,
        );
        let json = serde_json::json!({ "deleted": deleted }).to_string();
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Dọn file rác Livestream & `/tmp` và tìm tối đa 1 ứng viên `.ts` mồ côi để remux.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_clean_livestream_junk_json(
    livestream_dir_ptr: *const c_char,
    tmp_dir_ptr: *const c_char,
    active_paths_json_ptr: *const c_char,
    active_basenames_json_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if livestream_dir_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let ls_dir = match CStr::from_ptr(livestream_dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let tmp_dir = if tmp_dir_ptr.is_null() {
            "/tmp"
        } else {
            CStr::from_ptr(tmp_dir_ptr).to_str().unwrap_or("/tmp")
        };
        let active_paths: Vec<String> = if active_paths_json_ptr.is_null() {
            Vec::new()
        } else {
            CStr::from_ptr(active_paths_json_ptr)
                .to_str()
                .ok()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default()
        };
        let active_bases: Vec<String> = if active_basenames_json_ptr.is_null() {
            Vec::new()
        } else {
            CStr::from_ptr(active_basenames_json_ptr)
                .to_str()
                .ok()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default()
        };
        let res = clean_livestream_junk(
            Path::new(ls_dir),
            Path::new(tmp_dir),
            &active_paths,
            &active_bases,
        );
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Trả về kích thước lớn nhất của tệp thường bắt đầu bằng `prefix` trong thư mục `dir`.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_max_prefix_file_size(
    dir_ptr: *const c_char,
    prefix_ptr: *const c_char,
) -> c_ulonglong {
    ffi_guard(0, || {
        if dir_ptr.is_null() || prefix_ptr.is_null() {
            return 0;
        }
        let dir_s = match CStr::from_ptr(dir_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return 0,
        };
        let pref_s = match CStr::from_ptr(prefix_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return 0,
        };
        max_prefix_file_size(Path::new(dir_s), pref_s) as c_ulonglong
    })
}

/// C-ABI: Đọc trực tiếp lô file HTML tạm của `curl` và đánh giá trạng thái TikTok Live trong Rust.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_eval_tiktok_watch_batch_json(
    items_json_ptr: *const c_char,
    html_cap: c_ulonglong,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if items_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let items_str = match CStr::from_ptr(items_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let items: Vec<TikTokWatchBatchItem> = match serde_json::from_str(items_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let res = eval_tiktok_watch_batch(&items, html_cap as usize);
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Đóng gói backup `.tar.gz` riêng tư (`0o600`, `O_EXCL|O_NOFOLLOW`) kèm `manifest.json` bằng Rust.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_create_backup_tar_gz_json(
    dst_path_ptr: *const c_char,
    entries_json_ptr: *const c_char,
    created_at_ptr: *const c_char,
    hostname_ptr: *const c_char,
    webdav_root_ptr: *const c_char,
) -> *mut c_char {
    ffi_guard(std::ptr::null_mut(), || {
        if dst_path_ptr.is_null() || entries_json_ptr.is_null() {
            return std::ptr::null_mut();
        }
        let dst_path = match CStr::from_ptr(dst_path_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let entries_str = match CStr::from_ptr(entries_json_ptr).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let entries: Vec<BackupInputEntry> = match serde_json::from_str(entries_str) {
            Ok(v) => v,
            Err(_) => return std::ptr::null_mut(),
        };
        let created_at = if created_at_ptr.is_null() {
            ""
        } else {
            CStr::from_ptr(created_at_ptr).to_str().unwrap_or("")
        };
        let hostname = if hostname_ptr.is_null() {
            "unknown"
        } else {
            CStr::from_ptr(hostname_ptr).to_str().unwrap_or("unknown")
        };
        let webdav_root = if webdav_root_ptr.is_null() {
            ""
        } else {
            CStr::from_ptr(webdav_root_ptr).to_str().unwrap_or("")
        };
        let res = create_private_backup_tar_gz(
            Path::new(dst_path),
            &entries,
            created_at,
            hostname,
            webdav_root,
        );
        let json = match serde_json::to_string(&res) {
            Ok(j) => j,
            Err(_) => return std::ptr::null_mut(),
        };
        match CString::new(json) {
            Ok(cs) => cs.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    })
}

/// C-ABI: Giải phóng chuỗi được cấp phát bởi `nas_hasher_*_json`.
#[no_mangle]
pub unsafe extern "C" fn nas_hasher_free_string(ptr: *mut c_char) {
    ffi_guard((), || {
        if !ptr.is_null() {
            let _ = CString::from_raw(ptr);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffi_guard_catches_panic_and_returns_fallback() {
        let ptr: *mut c_char = ffi_guard(std::ptr::null_mut(), || panic!("boom"));
        assert!(ptr.is_null());
        let code: c_int = ffi_guard(-1, || panic!("boom"));
        assert_eq!(code, -1);
        let val: f64 = ffi_guard(-1.0, || panic!("boom"));
        assert_eq!(val, -1.0);
    }

    #[test]
    fn shared_rayon_pool_reuses_same_instance() {
        let p1 = shared_rayon_pool(2).expect("pool(2)");
        let p2 = shared_rayon_pool(2).expect("pool(2) again");
        assert!(std::ptr::eq(p1, p2));
        assert_eq!(p1.current_num_threads(), 2);
    }
}
