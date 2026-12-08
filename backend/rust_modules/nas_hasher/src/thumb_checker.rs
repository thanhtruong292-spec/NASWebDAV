use md5::{Digest, Md5};
use rayon::prelude::*;
use serde::Serialize;
use sha2::Sha256;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, Default)]
pub struct ThumbExistsBatchResult {
    pub missing: Vec<String>,
    pub source_versions: BTreeMap<String, String>,
}

fn build_parent_canon_map<'a>(
    base: &Path,
    rel_iter: impl Iterator<Item = &'a str>,
) -> HashMap<PathBuf, PathBuf> {
    let mut map = HashMap::new();
    if let Ok(canon_base) = fs::canonicalize(base) {
        map.insert(base.to_path_buf(), canon_base);
    }
    for rel in rel_iter {
        if rel.is_empty() {
            continue;
        }
        if let Some(parent) = base.join(rel).parent() {
            if !map.contains_key(parent) {
                let canon = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
                map.insert(parent.to_path_buf(), canon);
            }
        }
    }
    map
}

fn compute_thumb_path_cached(
    base_real: &str,
    thumb_dir_name: &str,
    source: &Path,
    parent_canon_map: Option<&HashMap<PathBuf, PathBuf>>,
) -> PathBuf {
    let base = Path::new(base_real);
    let is_symlink = fs::symlink_metadata(source)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    let canonical = if is_symlink {
        fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf())
    } else if let (Some(map), Some(parent), Some(fname)) =
        (parent_canon_map, source.parent(), source.file_name())
    {
        if let Some(canon_parent) = map.get(parent) {
            canon_parent.join(fname)
        } else {
            fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf())
        }
    } else {
        fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf())
    };
    let hash_input = match canonical.strip_prefix(base) {
        Ok(rel) if !rel.as_os_str().is_empty() && base_real.contains("New folder") => {
            format!("New folder/{}", rel.to_string_lossy())
        }
        Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().into_owned(),
        _ => canonical.to_string_lossy().into_owned(),
    };
    let digest = Md5::digest(hash_input.as_bytes());
    base.join(thumb_dir_name).join(format!("{}.jpg", hex::encode(digest)))
}

fn compute_thumb_path(base_real: &str, thumb_dir_name: &str, source: &Path) -> PathBuf {
    compute_thumb_path_cached(base_real, thumb_dir_name, source, None)
}

#[cfg(unix)]
fn stat_version_and_times(meta: &fs::Metadata) -> (String, i128, i128) {
    use std::os::unix::fs::MetadataExt;
    let mtime_ns = (meta.mtime() as i128) * 1_000_000_000 + (meta.mtime_nsec() as i128);
    let ctime_ns = (meta.ctime() as i128) * 1_000_000_000 + (meta.ctime_nsec() as i128);
    let raw = format!(
        "{}:{}:{}:{}:{}",
        meta.dev(),
        meta.ino(),
        meta.len(),
        mtime_ns,
        ctime_ns
    );
    let sha = hex::encode(Sha256::digest(raw.as_bytes()));
    (sha, mtime_ns, ctime_ns)
}

#[cfg(not(unix))]
fn stat_version_and_times(meta: &fs::Metadata) -> (String, i128, i128) {
    use std::time::UNIX_EPOCH;
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0);
    let raw = format!("0:0:{}:{}:{}", meta.len(), mtime_ns, mtime_ns);
    let sha = hex::encode(Sha256::digest(raw.as_bytes()));
    (sha, mtime_ns, mtime_ns)
}

#[cfg(target_os = "linux")]
fn read_source_version_xattr(target: &Path) -> Option<Vec<u8>> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(target.as_os_str().as_bytes()).ok()?;
    let attr_name = b"user.nas_source_version\0";
    let mut buf = [0u8; 128];
    let rc = unsafe {
        libc::getxattr(
            c_path.as_ptr(),
            attr_name.as_ptr() as *const libc::c_char,
            buf.as_mut_ptr() as *mut libc::c_void,
            buf.len(),
        )
    };
    if rc >= 0 && (rc as usize) <= buf.len() {
        Some(buf[..rc as usize].to_vec())
    } else if std::io::Error::last_os_error().raw_os_error() == Some(libc::ERANGE) {
        // An existing oversized version is invalid, not a reason to trust mtime.
        Some(Vec::new())
    } else {
        None
    }
}

#[cfg(not(target_os = "linux"))]
fn read_source_version_xattr(_target: &Path) -> Option<Vec<u8>> {
    None
}

/// Check `(is_current, Option<source_version_sha256>)` matching `_thumb_current` in `nas_api_server.py`.
fn check_one_thumb(source: &Path, target: &Path, min_size: u64, need_version_on_miss: bool) -> (bool, Option<String>) {
    let src_meta = match fs::metadata(source) {
        Ok(m) => m,
        Err(_) => return (false, None),
    };
    let cached_meta = match fs::metadata(target) {
        Ok(m) => m,
        Err(_) => {
            let ver = if need_version_on_miss {
                Some(stat_version_and_times(&src_meta).0)
            } else {
                None
            };
            return (false, ver);
        }
    };

    if let Some(xattr_bytes) = read_source_version_xattr(target) {
        let (ver, _, _) = stat_version_and_times(&src_meta);
        let ok = cached_meta.len() > 0 && xattr_bytes.as_slice() == ver.as_bytes();
        return (ok, if !ok && need_version_on_miss { Some(ver) } else { None });
    }

    let (ver, src_m_ns, src_c_ns) = stat_version_and_times(&src_meta);
    #[cfg(unix)]
    let cached_m_ns = {
        use std::os::unix::fs::MetadataExt;
        (cached_meta.mtime() as i128) * 1_000_000_000 + (cached_meta.mtime_nsec() as i128)
    };
    #[cfg(not(unix))]
    let cached_m_ns = stat_version_and_times(&cached_meta).1;

    let ok = cached_meta.len() > min_size && cached_m_ns >= src_m_ns.max(src_c_ns);
    (ok, if !ok && need_version_on_miss { Some(ver) } else { None })
}

/// Parallel batch check for `POST /api/thumb/exists` (`items` = `[(webdav_path, rel_path)]`).
pub fn check_thumbs_exists_batch(
    base_real: &str,
    thumb_dir_name: &str,
    min_size: u64,
    items: &[(String, String)],
    workers: usize,
) -> ThumbExistsBatchResult {
    if items.is_empty() {
        return ThumbExistsBatchResult::default();
    }
    let base_path = Path::new(base_real);
    let parent_map = build_parent_canon_map(base_path, items.iter().map(|(_, r)| r.as_str()));
    let run = || {
        items
            .par_iter()
            .filter_map(|(webdav_p, rel_p)| {
                let full_src = base_path.join(rel_p);
                let thumb_p = compute_thumb_path_cached(base_real, thumb_dir_name, &full_src, Some(&parent_map));
                let (is_cur, ver_opt) = check_one_thumb(&full_src, &thumb_p, min_size, true);
                if is_cur {
                    None
                } else {
                    Some((webdav_p.clone(), ver_opt))
                }
            })
            .collect::<Vec<(String, Option<String>)>>()
    };

    let misses = match crate::shared_rayon_pool(workers.clamp(1, 4)) {
        Some(pool) => pool.install(run),
        None => run(),
    };

    let mut missing = Vec::with_capacity(misses.len());
    let mut source_versions = BTreeMap::new();
    for (wp, v_opt) in misses {
        if let Some(v) = v_opt {
            source_versions.insert(wp.clone(), v);
        }
        missing.push(wp);
    }
    ThumbExistsBatchResult {
        missing,
        source_versions,
    }
}

/// Parallel batch filter for `_thumbnail_generator`: returns `Vec<u8>` (`1` = needs thumb, `0` = valid cached thumb exists).
pub fn filter_needs_thumb_flags(
    base_real: &str,
    thumb_dir_name: &str,
    min_size: u64,
    rel_paths: &[String],
    workers: usize,
) -> Vec<u8> {
    if rel_paths.is_empty() {
        return Vec::new();
    }
    let base_path = Path::new(base_real);
    let parent_map = build_parent_canon_map(base_path, rel_paths.iter().map(|r| r.as_str()));
    let run = || {
        rel_paths
            .par_iter()
            .map(|rel_p| {
                if rel_p.is_empty() {
                    return 0u8;
                }
                let full_src = base_path.join(rel_p);
                let thumb_p = compute_thumb_path_cached(base_real, thumb_dir_name, &full_src, Some(&parent_map));
                let (is_cur, _) = check_one_thumb(&full_src, &thumb_p, min_size, false);
                if is_cur { 0u8 } else { 1u8 }
            })
            .collect::<Vec<u8>>()
    };

    match crate::shared_rayon_pool(workers.clamp(1, 4)) {
        Some(pool) => pool.install(run),
        None => run(),
    }
}

#[derive(Debug, Serialize, Default)]
pub struct PublishImageThumbResult {
    pub ok: bool,
    pub neg_cache: bool,
    pub fallback_pil: bool,
    pub reason: String,
}

static THUMB_STAGE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

struct ThumbStageGuard {
    path: Option<PathBuf>,
}

impl Drop for ThumbStageGuard {
    fn drop(&mut self) {
        if let Some(ref p) = self.path {
            let _ = fs::remove_file(p);
        }
    }
}

#[cfg(target_os = "linux")]
fn write_source_version_xattr(staged: &Path, version: &str) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    if let Ok(c_path) = CString::new(staged.as_os_str().as_bytes()) {
        let attr_name = b"user.nas_source_version\0";
        unsafe {
            let _ = libc::setxattr(
                c_path.as_ptr(),
                attr_name.as_ptr() as *const libc::c_char,
                version.as_ptr() as *const libc::c_void,
                version.len(),
                0,
            );
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn write_source_version_xattr(_staged: &Path, _version: &str) {}

/// Atomic, source-version-verified, HEIF-magic-filtered image thumbnail generator & publisher.
/// Replaces ~12 per-file Python syscalls (`stat` + `mkstemp` + `open` 12B + FFI + `setxattr` + `stat` + `replace`) in 1 call.
pub fn publish_image_thumb(
    src_path: &Path,
    dst_path: &Path,
    max_size: u32,
    quality: u8,
) -> PublishImageThumbResult {
    use std::io::Read;
    use std::sync::atomic::Ordering;

    let src_meta = match fs::metadata(src_path) {
        Ok(m) if m.is_file() => m,
        _ => {
            return PublishImageThumbResult {
                ok: false,
                neg_cache: false,
                fallback_pil: false,
                reason: "missing_source".to_string(),
            }
        }
    };

    let (expected_ver, _, _) = stat_version_and_times(&src_meta);
    let src_len = src_meta.len();

    if src_len >= 12 {
        if let Ok(mut f) = fs::File::open(src_path) {
            let mut magic = [0u8; 12];
            if f.read_exact(&mut magic).is_ok()
                && &magic[4..8] == b"ftyp"
                && matches!(
                    &magic[8..12],
                    b"mif1"
                        | b"msf1"
                        | b"heic"
                        | b"heix"
                        | b"hevc"
                        | b"hevx"
                        | b"heim"
                        | b"heis"
                        | b"hevm"
                        | b"hevs"
                        | b"mif2"
                )
            {
                return PublishImageThumbResult {
                    ok: false,
                    neg_cache: true,
                    fallback_pil: false,
                    reason: "heif_magic".to_string(),
                };
            }
        }
    }

    if src_len < 200 {
        return PublishImageThumbResult {
            ok: false,
            neg_cache: false,
            fallback_pil: false,
            reason: "too_small".to_string(),
        };
    }

    let parent_dir = match dst_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => {
            return PublishImageThumbResult {
                ok: false,
                neg_cache: false,
                fallback_pil: false,
                reason: "invalid_dest".to_string(),
            }
        }
    };
    if fs::create_dir_all(parent_dir).is_err() {
        return PublishImageThumbResult {
            ok: false,
            neg_cache: false,
            fallback_pil: false,
            reason: "mkdir_failed".to_string(),
        };
    }

    let seq = THUMB_STAGE_SEQ.fetch_add(1, Ordering::Relaxed);
    let staged_path = parent_dir.join(format!(".thumb-{}-{}.jpg", std::process::id(), seq));
    let mut guard = ThumbStageGuard {
        path: Some(staged_path.clone()),
    };

    if let Err(err) = crate::image_thumb::generate_image_thumbnail(
        src_path,
        &staged_path,
        max_size,
        quality.clamp(1, 100),
    ) {
        return PublishImageThumbResult {
            ok: false,
            neg_cache: false,
            fallback_pil: true,
            reason: err,
        };
    }

    let staged_len = fs::metadata(&staged_path).map(|m| m.len()).unwrap_or(0);
    if staged_len <= 100 {
        return PublishImageThumbResult {
            ok: false,
            neg_cache: false,
            fallback_pil: true,
            reason: "empty_staged_thumb".to_string(),
        };
    }

    write_source_version_xattr(&staged_path, &expected_ver);

    let after_meta = match fs::metadata(src_path) {
        Ok(m) => m,
        Err(_) => {
            return PublishImageThumbResult {
                ok: false,
                neg_cache: false,
                fallback_pil: false,
                reason: "source_disappeared".to_string(),
            }
        }
    };
    if stat_version_and_times(&after_meta).0 != expected_ver {
        return PublishImageThumbResult {
            ok: false,
            neg_cache: false,
            fallback_pil: false,
            reason: "source_version_changed".to_string(),
        };
    }

    if let Err(e) = fs::rename(&staged_path, dst_path) {
        return PublishImageThumbResult {
            ok: false,
            neg_cache: false,
            fallback_pil: false,
            reason: format!("rename_failed:{}", e),
        };
    }
    guard.path = None;

    PublishImageThumbResult {
        ok: true,
        neg_cache: false,
        fallback_pil: false,
        reason: String::new(),
    }
}
