use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize)]
pub struct UsbSessionConfig {
    pub plan_file: String,
    pub src_root: String,
    pub dest_base: String,
    #[serde(default)]
    pub start_index: usize,
    #[serde(default)]
    pub resume_files_done: u64,
    #[serde(default)]
    pub resume_bytes_done: u64,
    #[serde(default)]
    pub bytes_total: u64,
    #[serde(default)]
    pub overwrite: bool,
    #[serde(default)]
    pub verify_checksum: bool,
    #[serde(default)]
    pub manifest_file: String,
    #[serde(default)]
    pub conflict_file: String,
    #[serde(default)]
    pub namespace_lock_path: String,
    #[serde(default = "default_neg_one")]
    pub owner_uid: i64,
    #[serde(default = "default_neg_one")]
    pub owner_gid: i64,
}

fn default_neg_one() -> i64 {
    -1
}

#[derive(Debug, Deserialize)]
struct PlanItem {
    #[serde(default)]
    rel: String,
    #[serde(default)]
    size: u64,
}

#[derive(Debug, Serialize, Clone)]
pub struct ConflictItem {
    pub source: String,
    pub dest: String,
    pub rel: String,
    pub source_name: String,
    pub dest_name: String,
    pub source_size: u64,
    pub dest_size: u64,
}

#[derive(Debug, Serialize, Clone)]
pub struct ErrorItem {
    pub source: String,
    pub dest: String,
    pub rel: String,
    pub source_name: String,
    pub dest_name: String,
    pub source_size: u64,
    pub error: String,
}

static STAGED_COUNTER: AtomicU64 = AtomicU64::new(1);

struct StagedFileGuard {
    path: Option<PathBuf>,
}

impl StagedFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for StagedFileGuard {
    fn drop(&mut self) {
        if let Some(ref p) = self.path {
            let _ = fs::remove_file(p);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileVersion {
    dev: u64,
    ino: u64,
    size: u64,
    mtime_ns: i128,
    ctime_ns: i128,
}

#[cfg(unix)]
fn metadata_version(meta: &fs::Metadata) -> FileVersion {
    use std::os::unix::fs::MetadataExt;
    FileVersion {
        dev: meta.dev(),
        ino: meta.ino(),
        size: meta.len(),
        mtime_ns: i128::from(meta.mtime()) * 1_000_000_000 + i128::from(meta.mtime_nsec()),
        ctime_ns: i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec()),
    }
}

#[cfg(not(unix))]
fn metadata_version(meta: &fs::Metadata) -> FileVersion {
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0);
    FileVersion {
        dev: 0,
        ino: 0,
        size: meta.len(),
        mtime_ns,
        ctime_ns: mtime_ns,
    }
}

#[cfg(unix)]
fn is_same_file(src: &Path, dst: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    if let (Ok(sm), Ok(dm)) = (fs::metadata(src), fs::metadata(dst)) {
        return sm.dev() == dm.dev() && sm.ino() == dm.ino();
    }
    false
}

#[cfg(not(unix))]
fn is_same_file(src: &Path, dst: &Path) -> bool {
    if let (Ok(sc), Ok(dc)) = (fs::canonicalize(src), fs::canonicalize(dst)) {
        return sc == dc;
    }
    false
}

#[cfg(target_os = "linux")]
fn apply_owner_and_mode_path(path: &Path, uid: i64, gid: i64, is_dir: bool) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::PermissionsExt;
    let mode = if is_dir { 0o2775 } else { 0o664 };
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    if uid >= 0 && gid >= 0 {
        if let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) {
            unsafe {
                let _ = libc::chown(c_path.as_ptr(), uid as libc::uid_t, gid as libc::gid_t);
            }
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn apply_owner_and_mode_path(_path: &Path, _uid: i64, _gid: i64, _is_dir: bool) {}

#[cfg(target_os = "linux")]
fn preserve_timestamps_and_perms_fd(file: &File, src_meta: &fs::Metadata, uid: i64, gid: i64) {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::io::AsRawFd;
    let fd = file.as_raw_fd();
    unsafe {
        let times = [
            libc::timespec {
                tv_sec: src_meta.atime() as libc::time_t,
                tv_nsec: src_meta.atime_nsec() as libc::c_long,
            },
            libc::timespec {
                tv_sec: src_meta.mtime() as libc::time_t,
                tv_nsec: src_meta.mtime_nsec() as libc::c_long,
            },
        ];
        let _ = libc::futimens(fd, times.as_ptr());
        let _ = libc::fchmod(fd, 0o664);
        if uid >= 0 && gid >= 0 {
            let _ = libc::fchown(fd, uid as libc::uid_t, gid as libc::gid_t);
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn preserve_timestamps_and_perms_fd(_file: &File, _src_meta: &fs::Metadata, _uid: i64, _gid: i64) {}

struct SharedNamespaceLock {
    #[allow(dead_code)]
    file: Option<File>,
}

impl SharedNamespaceLock {
    #[cfg(target_os = "linux")]
    fn acquire(lock_path: &str) -> io::Result<Self> {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        use std::os::unix::io::AsRawFd;
        if lock_path.is_empty() {
            return Ok(Self { file: None });
        }
        let p = Path::new(lock_path);
        let parent = p
            .parent()
            .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "Unsafe namespace lock directory"))?;
        let pmeta = fs::symlink_metadata(parent)?;
        if !pmeta.file_type().is_dir() || pmeta.uid() != 0 || (pmeta.mode() & 0o022) != 0 {
            return Err(io::Error::new(
                ErrorKind::PermissionDenied,
                "Unsafe namespace lock directory",
            ));
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .mode(0o644)
            .open(p)?;
        let fmeta = file.metadata()?;
        if !fmeta.file_type().is_file()
            || fmeta.uid() != 0
            || (fmeta.mode() & 0o022) != 0
            || fmeta.nlink() != 1
        {
            return Err(io::Error::new(
                ErrorKind::PermissionDenied,
                "Unsafe namespace lock file",
            ));
        }
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { file: Some(file) })
    }

    #[cfg(not(target_os = "linux"))]
    fn acquire(_lock_path: &str) -> io::Result<Self> {
        Ok(Self { file: None })
    }
}

#[cfg(target_os = "linux")]
impl Drop for SharedNamespaceLock {
    fn drop(&mut self) {
        use std::os::unix::io::AsRawFd;
        if let Some(ref f) = self.file {
            unsafe {
                let _ = libc::flock(f.as_raw_fd(), libc::LOCK_UN);
            }
        }
    }
}

fn ensure_dir_cached(
    dir: &Path,
    ensured_dirs: &mut HashSet<PathBuf>,
    uid: i64,
    gid: i64,
) -> io::Result<()> {
    if ensured_dirs.contains(dir) {
        return Ok(());
    }
    let mut missing_chain: Vec<PathBuf> = Vec::new();
    let mut cur = Some(dir);
    while let Some(p) = cur {
        if p.as_os_str().is_empty() || ensured_dirs.contains(p) || p.is_dir() {
            break;
        }
        missing_chain.push(p.to_path_buf());
        cur = p.parent();
    }
    fs::create_dir_all(dir)?;
    for created in missing_chain.iter().rev() {
        apply_owner_and_mode_path(created, uid, gid, true);
        ensured_dirs.insert(created.clone());
    }
    ensured_dirs.insert(dir.to_path_buf());
    Ok(())
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn emit_event<W: Write>(writer: &mut W, val: &serde_json::Value) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, val)?;
    writer.write_all(b"\n")?;
    writer.flush()
}

fn format_usb_error(err: &io::Error, src: &Path) -> (String, bool) {
    let is_eio = err.raw_os_error() == Some(5);
    if is_eio {
        let name = src.file_name().and_then(|s| s.to_str()).unwrap_or("");
        (
            format!(
                "I/O error khi đọc USB. Kernel đang báo lỗi đọc thiết bị, thường là sector lỗi/ổ USB hỏng hoặc box/cáp rớt kết nối. File đã được bỏ qua: {}",
                name
            ),
            true,
        )
    } else {
        (err.to_string(), false)
    }
}

enum CopyOutcome {
    Copied { sha256: String },
    Conflict,
    Cancelled,
}

#[allow(clippy::too_many_arguments)]
fn copy_and_publish_one<W: Write>(
    src: &Path,
    dst: &Path,
    rel: &str,
    cfg: &UsbSessionConfig,
    copy_buf: &mut [u8],
    cancelled: &Arc<AtomicBool>,
    out_writer: &mut W,
    last_emit: &mut Instant,
    speed_window_start: &mut Instant,
    speed_window_bytes: &mut u64,
    plan_idx: usize,
    done: u64,
    skipped: u64,
    failed: u64,
    bytes_done: &mut u64,
    bytes_processed: &mut u64,
    conflict_count: u64,
    pending_errors_total: usize,
) -> io::Result<CopyOutcome> {
    if cancelled.load(Ordering::Relaxed) {
        return Ok(CopyOutcome::Cancelled);
    }
    if dst.exists() && is_same_file(src, dst) {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Source and destination refer to the same file",
        ));
    }
    if !cfg.overwrite && fs::symlink_metadata(dst).is_ok() {
        return Ok(CopyOutcome::Conflict);
    }

    let src_meta = fs::metadata(src)?;
    if !src_meta.is_file() {
        return Err(io::Error::new(ErrorKind::InvalidInput, "USB source is not a regular file"));
    }
    let expected_ver = metadata_version(&src_meta);
    let file_size = expected_ver.size;
    let parent_dir = dst
        .parent()
        .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "missing destination directory"))?;

    let seq = STAGED_COUNTER.fetch_add(1, Ordering::Relaxed);
    let staged_path = parent_dir.join(format!(".nas-usb-{}-{}.tmp", std::process::id(), seq));
    let mut open_opts = OpenOptions::new();
    open_opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.mode(0o600);
    }
    let mut staged_file = open_opts.open(&staged_path)?;
    let mut guard = StagedFileGuard::new(staged_path.clone());

    let mut src_file = File::open(src)?;
    let mut hasher = if cfg.verify_checksum {
        Some(Sha256::new())
    } else {
        None
    };

    let mut current_copied: u64 = 0;
    let mut advised = 0;
    let file_name = src.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let src_str = src.to_string_lossy();
    let dst_str = dst.to_string_lossy();

    loop {
        if cancelled.load(Ordering::Relaxed) {
            *bytes_done = bytes_done.saturating_sub(current_copied);
            *bytes_processed = bytes_processed.saturating_sub(current_copied);
            return Ok(CopyOutcome::Cancelled);
        }
        let n = match src_file.read(copy_buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => {
                *bytes_done = bytes_done.saturating_sub(current_copied);
                *bytes_processed = bytes_processed.saturating_sub(current_copied);
                return Err(e);
            }
        };
        if let Err(e) = staged_file.write_all(&copy_buf[..n]) {
            *bytes_done = bytes_done.saturating_sub(current_copied);
            *bytes_processed = bytes_processed.saturating_sub(current_copied);
            return Err(e);
        }
        if let Some(ref mut h) = hasher {
            h.update(&copy_buf[..n]);
        }
        let delta = n as u64;
        current_copied += delta;
        crate::duplicates::advise_consumed(&src_file, current_copied, &mut advised);
        *bytes_done += delta;
        *bytes_processed += delta;
        *speed_window_bytes += delta;

        if last_emit.elapsed().as_secs_f64() >= 0.75 {
            let win_elapsed = speed_window_start.elapsed().as_secs_f64();
            let speed = if win_elapsed >= 10.0 {
                let s = (*speed_window_bytes as f64 / win_elapsed) as u64;
                *speed_window_bytes = 0;
                *speed_window_start = Instant::now();
                s
            } else {
                (*speed_window_bytes as f64 / win_elapsed.max(0.001)) as u64
            };
            let remaining = if cfg.bytes_total > 0 {
                cfg.bytes_total.saturating_sub(*bytes_processed)
            } else {
                file_size.saturating_sub(current_copied)
            };
            let eta = if speed > 0 { remaining / speed } else { 0 };
            let _ = emit_event(
                out_writer,
                &serde_json::json!({
                    "ev": "progress",
                    "plan_index": plan_idx,
                    "done": done,
                    "skipped": skipped,
                    "failed": failed,
                    "bytes_done": *bytes_done,
                    "bytes_processed": *bytes_processed,
                    "current_file": file_name,
                    "current_source": src_str,
                    "current_dest": dst_str,
                    "current_file_done": current_copied,
                    "current_file_total": file_size,
                    "speed": speed,
                    "eta": eta,
                    "conflict_count": conflict_count,
                    "pending_errors_count": pending_errors_total,
                    "rel": rel,
                }),
            );
            *last_emit = Instant::now();
        }
    }

    if cancelled.load(Ordering::Relaxed) {
        *bytes_done = bytes_done.saturating_sub(current_copied);
        *bytes_processed = bytes_processed.saturating_sub(current_copied);
        return Ok(CopyOutcome::Cancelled);
    }

    // Verify source version did not mutate during USB read
    let after_src_meta = match fs::metadata(src) {
        Ok(m) => m,
        Err(e) => {
            *bytes_done = bytes_done.saturating_sub(current_copied);
            *bytes_processed = bytes_processed.saturating_sub(current_copied);
            return Err(e);
        }
    };
    if !after_src_meta.is_file() || metadata_version(&after_src_meta) != expected_ver {
        *bytes_done = bytes_done.saturating_sub(current_copied);
        *bytes_processed = bytes_processed.saturating_sub(current_copied);
        return Err(io::Error::new(ErrorKind::InvalidData, "USB source changed during copy"));
    }
    if current_copied != file_size || staged_file.metadata()?.len() != file_size {
        *bytes_done = bytes_done.saturating_sub(current_copied);
        *bytes_processed = bytes_processed.saturating_sub(current_copied);
        return Err(io::Error::new(ErrorKind::UnexpectedEof, "Incomplete USB copy"));
    }

    preserve_timestamps_and_perms_fd(&staged_file, &src_meta, cfg.owner_uid, cfg.owner_gid);
    if let Err(e) = staged_file.sync_all() {
        *bytes_done = bytes_done.saturating_sub(current_copied);
        *bytes_processed = bytes_processed.saturating_sub(current_copied);
        return Err(e);
    }
    drop(staged_file);

    // Acquire shared duplicate namespace lock before atomic publish
    let _ns_lock = match SharedNamespaceLock::acquire(&cfg.namespace_lock_path) {
        Ok(l) => l,
        Err(e) => {
            *bytes_done = bytes_done.saturating_sub(current_copied);
            *bytes_processed = bytes_processed.saturating_sub(current_copied);
            return Err(e);
        }
    };

    if cancelled.load(Ordering::Relaxed) {
        *bytes_done = bytes_done.saturating_sub(current_copied);
        *bytes_processed = bytes_processed.saturating_sub(current_copied);
        return Ok(CopyOutcome::Cancelled);
    }

    if cfg.overwrite {
        if let Err(e) = fs::rename(&staged_path, dst) {
            *bytes_done = bytes_done.saturating_sub(current_copied);
            *bytes_processed = bytes_processed.saturating_sub(current_copied);
            return Err(e);
        }
        guard.disarm();
    } else {
        match fs::hard_link(&staged_path, dst) {
            Ok(()) => {
                let _ = fs::remove_file(&staged_path);
                guard.disarm();
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                *bytes_done = bytes_done.saturating_sub(current_copied);
                *bytes_processed = bytes_processed.saturating_sub(current_copied);
                return Ok(CopyOutcome::Conflict);
            }
            Err(e) => {
                *bytes_done = bytes_done.saturating_sub(current_copied);
                *bytes_processed = bytes_processed.saturating_sub(current_copied);
                return Err(e);
            }
        }
    }

    #[cfg(unix)]
    {
        if let Ok(dir_f) = File::open(parent_dir) {
            let _ = dir_f.sync_all();
        }
    }

    let sha_hex = hasher
        .map(|h| hex::encode(h.finalize()))
        .unwrap_or_default();
    Ok(CopyOutcome::Copied { sha256: sha_hex })
}

/// Run an entire USB Import copy/conflict/retry/manifest session inside one persistent Rust worker.
pub fn run_usb_session_cli(config_path: &Path) -> Result<(), String> {
    let raw_cfg = fs::read_to_string(config_path)
        .map_err(|e| format!("Failed to read usb session config: {}", e))?;
    let cfg: UsbSessionConfig = serde_json::from_str(&raw_cfg)
        .map_err(|e| format!("Invalid usb session config: {}", e))?;

    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let cancel_flag = Arc::clone(&cancelled);
        thread::spawn(move || {
            let stdin = io::stdin();
            let mut line = String::new();
            let mut reader = BufReader::new(stdin.lock());
            while let Ok(n) = reader.read_line(&mut line) {
                if n == 0 {
                    break;
                }
                if line.trim().eq_ignore_ascii_case("cancel") {
                    cancel_flag.store(true, Ordering::SeqCst);
                    break;
                }
                line.clear();
            }
        });
    }

    let stdout = io::stdout();
    let mut out_writer = BufWriter::new(stdout.lock());

    let src_root = Path::new(&cfg.src_root);
    let dest_base = Path::new(&cfg.dest_base);
    let mut ensured_dirs: HashSet<PathBuf> = HashSet::with_capacity(256);
    let mut changed_dirs: HashSet<String> = HashSet::with_capacity(256);
    ensure_dir_cached(dest_base, &mut ensured_dirs, cfg.owner_uid, cfg.owner_gid)
        .map_err(|e| format!("Failed to create dest_base: {}", e))?;

    let mut manifest_writer = if cfg.verify_checksum && !cfg.manifest_file.is_empty() {
        let mf = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&cfg.manifest_file)
            .map_err(|e| format!("Failed to open manifest: {}", e))?;
        Some(BufWriter::with_capacity(256 * 1024, mf))
    } else {
        None
    };

    let mut conflict_writer = if !cfg.conflict_file.is_empty() {
        let cf = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&cfg.conflict_file)
            .map_err(|e| format!("Failed to open conflict log: {}", e))?;
        Some(BufWriter::with_capacity(256 * 1024, cf))
    } else {
        None
    };

    let plan_f = File::open(&cfg.plan_file)
        .map_err(|e| format!("Failed to open plan file: {}", e))?;
    let plan_reader = BufReader::with_capacity(128 * 1024, plan_f);

    let mut copy_buf = vec![0u8; 1024 * 1024]; // Reusable 1MB session buffer
    let mut done: u64 = cfg.resume_files_done;
    let mut skipped: u64 = 0;
    let mut failed: u64 = 0;
    let mut bytes_done: u64 = cfg.resume_bytes_done;
    let mut bytes_processed: u64 = cfg.resume_bytes_done;
    let mut conflict_count: u64 = 0;
    let mut sampled_conflicts: usize = 0;
    let mut retry_queue: Vec<(String, PathBuf, PathBuf, u64)> = Vec::new();
    let mut perm_error_count: usize = 0;
    let mut last_plan_index: usize = cfg.start_index;

    let mut last_emit = Instant::now();
    let mut speed_window_start = Instant::now();
    let mut speed_window_bytes: u64 = 0;

    for (idx, line_res) in plan_reader.lines().enumerate() {
        if idx < cfg.start_index {
            continue;
        }
        if cancelled.load(Ordering::Relaxed) {
            if let Some(ref mut cw) = conflict_writer {
                let _ = cw.flush();
            }
            if let Some(ref mut mw) = manifest_writer {
                let _ = mw.flush();
            }
            let _ = emit_event(
                &mut out_writer,
                &serde_json::json!({
                    "ev": "done",
                    "cancelled": true,
                    "plan_index": last_plan_index,
                    "done": done,
                    "skipped": skipped,
                    "failed": failed,
                    "bytes_done": bytes_done,
                    "bytes_processed": bytes_processed,
                    "conflict_count": conflict_count,
                    "changed_dirs": changed_dirs.into_iter().collect::<Vec<_>>(),
                }),
            );
            return Ok(());
        }
        let line = match line_res {
            Ok(l) => l,
            Err(_) => continue,
        };
        let item: PlanItem = match serde_json::from_str(&line) {
            Ok(it) => it,
            Err(_) => continue,
        };
        let rel = item.rel.trim();
        if rel.is_empty()
            || Path::new(rel)
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir))
        {
            continue;
        }
        let src = src_root.join(rel);
        let dst = dest_base.join(rel);
        let src_size = item.size;

        let step_res = (|| -> io::Result<CopyOutcome> {
            if let Some(parent) = dst.parent() {
                ensure_dir_cached(parent, &mut ensured_dirs, cfg.owner_uid, cfg.owner_gid)?;
            }
            copy_and_publish_one(
                &src,
                &dst,
                rel,
                &cfg,
                &mut copy_buf,
                &cancelled,
                &mut out_writer,
                &mut last_emit,
                &mut speed_window_start,
                &mut speed_window_bytes,
                idx,
                done,
                skipped,
                failed,
                &mut bytes_done,
                &mut bytes_processed,
                conflict_count,
                perm_error_count + retry_queue.len(),
            )
        })();

        match step_res {
            Ok(CopyOutcome::Cancelled) => {
                if let Some(ref mut cw) = conflict_writer {
                    let _ = cw.flush();
                }
                if let Some(ref mut mw) = manifest_writer {
                    let _ = mw.flush();
                }
                let _ = emit_event(
                    &mut out_writer,
                    &serde_json::json!({
                        "ev": "done",
                        "cancelled": true,
                        "plan_index": last_plan_index,
                        "done": done,
                        "skipped": skipped,
                        "failed": failed,
                        "bytes_done": bytes_done,
                        "bytes_processed": bytes_processed,
                        "conflict_count": conflict_count,
                        "changed_dirs": changed_dirs.into_iter().collect::<Vec<_>>(),
                    }),
                );
                return Ok(());
            }
            Ok(CopyOutcome::Conflict) => {
                let dst_size = fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);
                let c_item = ConflictItem {
                    source: src.to_string_lossy().into_owned(),
                    dest: dst.to_string_lossy().into_owned(),
                    rel: rel.to_string(),
                    source_name: src.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                    dest_name: dst.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                    source_size: src_size,
                    dest_size: dst_size,
                };
                if let Some(ref mut cw) = conflict_writer {
                    let _ = serde_json::to_writer(&mut *cw, &c_item);
                    let _ = cw.write_all(b"\n");
                }
                conflict_count += 1;
                skipped += 1;
                bytes_processed += src_size;
                last_plan_index = idx + 1;

                if sampled_conflicts < 200 {
                    sampled_conflicts += 1;
                    let _ = emit_event(
                        &mut out_writer,
                        &serde_json::json!({
                            "ev": "conflict",
                            "item": c_item,
                            "conflict_count": conflict_count,
                            "skipped": skipped,
                            "bytes_processed": bytes_processed,
                            "plan_index": last_plan_index,
                        }),
                    );
                    last_emit = Instant::now();
                } else if conflict_count % 200 == 0 || last_emit.elapsed().as_secs_f64() >= 1.5 {
                    if let Some(ref mut cw) = conflict_writer {
                        let _ = cw.flush();
                    }
                    let _ = emit_event(
                        &mut out_writer,
                        &serde_json::json!({
                            "ev": "conflict",
                            "conflict_count": conflict_count,
                            "skipped": skipped,
                            "bytes_processed": bytes_processed,
                            "plan_index": last_plan_index,
                        }),
                    );
                    last_emit = Instant::now();
                }
            }
            Ok(CopyOutcome::Copied { sha256 }) => {
                done += 1;
                last_plan_index = idx + 1;
                if let Some(parent) = dst.parent() {
                    changed_dirs.insert(parent.to_string_lossy().into_owned());
                }
                if !sha256.is_empty() {
                    if let Some(ref mut mw) = manifest_writer {
                        let _ = serde_json::to_writer(
                            &mut *mw,
                            &serde_json::json!({
                                "rel": rel,
                                "size": src_size,
                                "sha256": sha256,
                                "ts": now_unix_secs(),
                            }),
                        );
                        let _ = mw.write_all(b"\n");
                    }
                }
                if (done + skipped + failed) % 20 == 0 || last_emit.elapsed().as_secs_f64() >= 0.75 {
                    let _ = emit_event(
                        &mut out_writer,
                        &serde_json::json!({
                            "ev": "checkpoint",
                            "plan_index": last_plan_index,
                            "done": done,
                            "skipped": skipped,
                            "failed": failed,
                            "bytes_done": bytes_done,
                            "bytes_processed": bytes_processed,
                            "conflict_count": conflict_count,
                            "pending_errors_count": perm_error_count + retry_queue.len(),
                        }),
                    );
                    last_emit = Instant::now();
                }
            }
            Err(err) => {
                let (msg, is_eio) = format_usb_error(&err, &src);
                let mut err_str = err.to_string();
                if err_str.len() > 300 {
                    err_str.truncate(300);
                }
                let e_item = ErrorItem {
                    source: src.to_string_lossy().into_owned(),
                    dest: dst.to_string_lossy().into_owned(),
                    rel: rel.to_string(),
                    source_name: src.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                    dest_name: dst.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                    source_size: src_size,
                    error: err_str,
                };
                if is_eio {
                    failed += 1;
                    perm_error_count += 1;
                } else {
                    retry_queue.push((rel.to_string(), src, dst, src_size));
                }
                last_plan_index = idx + 1;
                let _ = emit_event(
                    &mut out_writer,
                    &serde_json::json!({
                        "ev": "error",
                        "item": e_item,
                        "permanent": is_eio,
                        "last_error": msg,
                        "failed": failed,
                        "pending_errors_count": perm_error_count + retry_queue.len(),
                        "plan_index": last_plan_index,
                    }),
                );
            }
        }
    }

    // Retry pass for transient non-EIO failures
    if !retry_queue.is_empty() && !cancelled.load(Ordering::Relaxed) {
        let _ = emit_event(
            &mut out_writer,
            &serde_json::json!({
                "ev": "retry_start",
                "count": retry_queue.len(),
            }),
        );
        for (rel, src, dst, src_size) in retry_queue {
            if cancelled.load(Ordering::Relaxed) {
                break;
            }
            let retry_res = (|| -> io::Result<CopyOutcome> {
                if !src.exists() {
                    return Err(io::Error::new(ErrorKind::NotFound, src.to_string_lossy().into_owned()));
                }
                if let Some(parent) = dst.parent() {
                    ensure_dir_cached(parent, &mut ensured_dirs, cfg.owner_uid, cfg.owner_gid)?;
                }
                copy_and_publish_one(
                    &src,
                    &dst,
                    &rel,
                    &cfg,
                    &mut copy_buf,
                    &cancelled,
                    &mut out_writer,
                    &mut last_emit,
                    &mut speed_window_start,
                    &mut speed_window_bytes,
                    last_plan_index,
                    done,
                    skipped,
                    failed,
                    &mut bytes_done,
                    &mut bytes_processed,
                    conflict_count,
                    perm_error_count,
                )
            })();

            match retry_res {
                Ok(CopyOutcome::Cancelled) => break,
                Ok(CopyOutcome::Conflict) => {
                    let dst_size = fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);
                    let c_item = ConflictItem {
                        source: src.to_string_lossy().into_owned(),
                        dest: dst.to_string_lossy().into_owned(),
                        rel: rel.clone(),
                        source_name: src.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                        dest_name: dst.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                        source_size: src_size,
                        dest_size: dst_size,
                    };
                    if let Some(ref mut cw) = conflict_writer {
                        let _ = serde_json::to_writer(&mut *cw, &c_item);
                        let _ = cw.write_all(b"\n");
                    }
                    conflict_count += 1;
                    skipped += 1;
                    if sampled_conflicts < 200 {
                        sampled_conflicts += 1;
                        let _ = emit_event(
                            &mut out_writer,
                            &serde_json::json!({
                                "ev": "conflict",
                                "item": c_item,
                                "conflict_count": conflict_count,
                                "skipped": skipped,
                                "bytes_processed": bytes_processed,
                                "plan_index": last_plan_index,
                            }),
                        );
                    }
                }
                Ok(CopyOutcome::Copied { sha256 }) => {
                    done += 1;
                    if let Some(parent) = dst.parent() {
                        changed_dirs.insert(parent.to_string_lossy().into_owned());
                    }
                    if !sha256.is_empty() {
                        if let Some(ref mut mw) = manifest_writer {
                            let _ = serde_json::to_writer(
                                &mut *mw,
                                &serde_json::json!({
                                    "rel": rel,
                                    "size": src_size,
                                    "sha256": sha256,
                                    "ts": now_unix_secs(),
                                }),
                            );
                            let _ = mw.write_all(b"\n");
                        }
                    }
                }
                Err(err) => {
                    failed += 1;
                    perm_error_count += 1;
                    let (msg, _) = format_usb_error(&err, &src);
                    let mut err_str = err.to_string();
                    if err_str.len() > 300 {
                        err_str.truncate(300);
                    }
                    let e_item = ErrorItem {
                        source: src.to_string_lossy().into_owned(),
                        dest: dst.to_string_lossy().into_owned(),
                        rel,
                        source_name: src.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                        dest_name: dst.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
                        source_size: src_size,
                        error: err_str,
                    };
                    let _ = emit_event(
                        &mut out_writer,
                        &serde_json::json!({
                            "ev": "error",
                            "item": e_item,
                            "permanent": true,
                            "last_error": msg,
                            "failed": failed,
                            "pending_errors_count": perm_error_count,
                            "plan_index": last_plan_index,
                        }),
                    );
                }
            }
        }
    }

    if let Some(mut mw) = manifest_writer {
        let _ = mw.flush();
        if let Ok(inner) = mw.into_inner() {
            let _ = inner.sync_all();
        }
    }
    if let Some(mut cw) = conflict_writer {
        let _ = cw.flush();
    }
    apply_owner_and_mode_path(dest_base, cfg.owner_uid, cfg.owner_gid, true);

    let was_cancelled = cancelled.load(Ordering::Relaxed);
    let _ = emit_event(
        &mut out_writer,
        &serde_json::json!({
            "ev": "done",
            "cancelled": was_cancelled,
            "plan_index": last_plan_index,
            "done": done,
            "skipped": skipped,
            "failed": failed,
            "bytes_done": bytes_done,
            "bytes_processed": bytes_processed,
            "conflict_count": conflict_count,
            "changed_dirs": changed_dirs.into_iter().collect::<Vec<_>>(),
        }),
    );
    Ok(())
}
