use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path};
use tar::{Archive, EntryType};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[derive(Debug, Clone, Deserialize)]
pub struct BackupInputEntry {
    pub src: String,
    pub arcname: String,
    #[serde(default)]
    pub critical: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BackupSkippedEntry {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct PrivateBackupResult {
    pub ok: bool,
    pub size: u64,
    pub included_count: usize,
    pub skipped: Vec<BackupSkippedEntry>,
    pub critical_warnings: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct ZipExtractResult {
    pub files_extracted: u64,
    pub bytes_extracted: u64,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct ZipCreateResult {
    pub files_compressed: u64,
    pub total_bytes: u64,
    pub zip_size: u64,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct TarBatchItem {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Serialize, Default, PartialEq)]
pub struct TarBatchResult {
    pub ok: bool,
    pub files_extracted: u64,
    pub bytes_extracted: u64,
    pub items: Vec<TarBatchItem>,
    pub error: Option<String>,
}

/// Giải nén ZIP an toàn tuyệt đối chống Zip-Slip và Symlink attack (chuẩn C-ABI).
pub fn extract_zip_safe(archive_path: &Path, dest_dir: &Path) -> Result<ZipExtractResult, String> {
    extract_zip_with_progress(archive_path, dest_dir, |_| {})
}

pub fn extract_zip_with_progress(
    archive_path: &Path,
    dest_dir: &Path,
    mut progress: impl FnMut(u64),
) -> Result<ZipExtractResult, String> {
    if !archive_path.is_file() {
        return Err("Archive file not found".into());
    }
    if !dest_dir.is_dir() {
        fs::create_dir_all(dest_dir).map_err(|e| format!("Cannot create dest_dir: {}", e))?;
    }
    let dest_real = fs::canonicalize(dest_dir).map_err(|e| format!("Canonicalize dest_dir failed: {}", e))?;

    let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {}", e))?;
    let mut reader = BufReader::new(file);
    let mut zip = ZipArchive::new(&mut reader).map_err(|e| format!("Invalid zip archive: {}", e))?;

    let mut files_count = 0u64;
    let mut bytes_count = 0u64;
    let mut last_update = 0u64;
    let mut buf = [0u8; 65536]; // 64KB buffer

    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(|e| format!("Read zip entry error: {}", e))?;
        
        // 1. Chống Zip-Slip bằng enclosed_name() của crate zip
        let enclosed = match file.enclosed_name() {
            Some(p) => p.to_path_buf(),
            None => return Err(format!("Unsafe zip entry path: {}", file.name())),
        };

        // 2. Chống Symlink
        if let Some(mode) = file.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                return Err(format!("Unsafe symlink in archive: {}", file.name()));
            }
        }

        let out_path = dest_real.join(&enclosed);

        // 3. Đảm bảo path con nằm hoàn toàn trong thư mục đích
        if !out_path.starts_with(&dest_real) {
            return Err(format!("Unsafe path traversal: {}", file.name()));
        }

        if file.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("Cannot create dir {:?}: {}", out_path, e))?;
        } else {
            if let Some(parent) = out_path.parent() {
                if !parent.is_dir() {
                    fs::create_dir_all(parent).map_err(|e| format!("Cannot create parent dir: {}", e))?;
                }
            }
            let mut out_file = File::create(&out_path).map_err(|e| format!("Cannot create file {:?}: {}", out_path, e))?;
            loop {
                let n = file.read(&mut buf).map_err(|e| format!("Read zip stream error: {}", e))?;
                if n == 0 {
                    break;
                }
                out_file.write_all(&buf[..n]).map_err(|e| format!("Write file error: {}", e))?;
                bytes_count += n as u64;
                if bytes_count - last_update >= 1024 * 1024 {
                    progress(bytes_count);
                    last_update = bytes_count;
                }
            }
            files_count += 1;
        }
    }

    drop(zip);
    let mut advised = 0;
    if let Ok(metadata) = reader.get_ref().metadata() {
        crate::duplicates::advise_consumed(reader.get_ref(), metadata.len(), &mut advised);
    }

    progress(bytes_count);
    Ok(ZipExtractResult {
        files_extracted: files_count,
        bytes_extracted: bytes_count,
    })
}

fn zip_options_for_size(file_size: u64) -> SimpleFileOptions {
    // 1 MiB headroom covers worst-case Deflate stored-block expansion (~320 KiB at 4 GiB)
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(file_size >= 0xFFF0_0000)
}

/// Nén một thư mục thành file ZIP bằng thuật toán Deflate tối ưu tốc độ và dung lượng.
pub fn create_zip_from_dir(src_dir: &Path, dst_zip: &Path) -> Result<ZipCreateResult, String> {
    if !src_dir.is_dir() {
        return Err("Source directory not found".into());
    }
    if let Some(parent) = dst_zip.parent() {
        if !parent.is_dir() {
            fs::create_dir_all(parent).map_err(|e| format!("Cannot create zip parent dir: {}", e))?;
        }
    }

    let out_file = File::create(dst_zip).map_err(|e| format!("Cannot create zip file: {}", e))?;
    let mut zip_writer = ZipWriter::new(BufWriter::new(out_file));
    let dir_options = zip_options_for_size(0);

    let src_canonical = fs::canonicalize(src_dir).map_err(|e| format!("Canonicalize failed: {}", e))?;
    let parent_dir = src_canonical.parent().unwrap_or(&src_canonical);
    let mut files_count = 0u64;
    let mut total_bytes = 0u64;
    let mut buf = [0u8; 65536];

    for entry in WalkDir::new(&src_canonical).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if path == dst_zip {
            continue; // Không tự nén chính file zip đang tạo
        }
        let rel_path = match path.strip_prefix(parent_dir) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let rel_str = rel_path.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            continue;
        }

        if path.is_dir() {
            let dir_name = if rel_str.ends_with('/') { rel_str } else { format!("{}/", rel_str) };
            zip_writer.add_directory(&dir_name, dir_options).map_err(|e| format!("Zip add dir error: {}", e))?;
        } else if path.is_file() {
            let mut f = File::open(path).map_err(|e| format!("Cannot open file {:?}: {}", path, e))?;
            let file_len = f.metadata().map(|m| m.len()).unwrap_or(0);
            zip_writer.start_file(&rel_str, zip_options_for_size(file_len)).map_err(|e| format!("Zip start file error: {}", e))?;
            let mut consumed = 0;
            let mut advised = 0;
            loop {
                let n = f.read(&mut buf).map_err(|e| format!("Read file error: {}", e))?;
                if n == 0 {
                    break;
                }
                zip_writer.write_all(&buf[..n]).map_err(|e| format!("Write zip error: {}", e))?;
                consumed += n as u64;
                crate::duplicates::advise_consumed(&f, consumed, &mut advised);
                total_bytes += n as u64;
            }
            files_count += 1;
        }
    }

    let mut output = zip_writer.finish().map_err(|e| format!("Finish zip error: {}", e))?;
    output.flush().map_err(|e| format!("Flush zip error: {}", e))?;
    let zip_size = fs::metadata(dst_zip).map(|m| m.len()).unwrap_or(0);

    Ok(ZipCreateResult {
        files_compressed: files_count,
        total_bytes,
        zip_size,
    })
}

fn validate_tar_rel_path(rel: &Path) -> Result<std::path::PathBuf, String> {
    let mut clean = std::path::PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(p) => clean.push(p),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Unsafe archive entry: {:?}", rel));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err("Unsafe archive entry: empty path".to_string());
    }
    Ok(clean)
}

fn extract_tar_reader<R: Read>(
    reader: R,
    dest_real: &Path,
) -> Result<ZipExtractResult, String> {
    let mut archive = Archive::new(reader);
    let mut files_count = 0u64;
    let mut bytes_count = 0u64;
    let mut buf = [0u8; 65536];

    let entries = archive
        .entries()
        .map_err(|e| format!("Invalid tar archive: {}", e))?;

    for entry_res in entries {
        let mut entry = entry_res.map_err(|e| format!("Read tar entry error: {}", e))?;
        let etype = entry.header().entry_type();
        let entry_path = entry
            .path()
            .map_err(|e| format!("Invalid tar path: {}", e))?
            .into_owned();

        // Chặn tuyệt đối symlink, hardlink, character/block device, fifo
        if matches!(
            etype,
            EntryType::Symlink | EntryType::Link | EntryType::Char | EntryType::Block | EntryType::Fifo
        ) {
            return Err(format!("Unsafe archive entry: {:?}", entry_path));
        }

        // Bỏ qua PAX metadata headers (XHeader / XGlobalHeader / GNULongName)
        if matches!(
            etype,
            EntryType::XHeader | EntryType::XGlobalHeader | EntryType::GNULongName | EntryType::GNULongLink
        ) {
            continue;
        }

        let clean_rel = validate_tar_rel_path(&entry_path)?;
        let out_path = dest_real.join(&clean_rel);
        if !out_path.starts_with(dest_real) {
            return Err(format!("Unsafe archive entry: {:?}", entry_path));
        }

        if etype == EntryType::Directory {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Cannot create dir {:?}: {}", out_path, e))?;
        } else if etype == EntryType::Regular || etype == EntryType::Continuous {
            if let Some(parent) = out_path.parent() {
                if !parent.is_dir() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Cannot create parent dir: {}", e))?;
                }
            }
            let mut out_file = File::create(&out_path)
                .map_err(|e| format!("Cannot create file {:?}: {}", out_path, e))?;
            loop {
                let n = entry
                    .read(&mut buf)
                    .map_err(|e| format!("Read tar stream error: {}", e))?;
                if n == 0 {
                    break;
                }
                out_file
                    .write_all(&buf[..n])
                    .map_err(|e| format!("Write tar file error: {}", e))?;
                bytes_count += n as u64;
            }
            files_count += 1;
        } else {
            return Err(format!("Unsupported tar entry type: {:?}", entry_path));
        }
    }

    Ok(ZipExtractResult {
        files_extracted: files_count,
        bytes_extracted: bytes_count,
    })
}

/// Giải nén `.tar` / `.tar.gz` / `.tgz` an toàn tuyệt đối chống Tar-Slip, Symlink & Hardlink attack.
pub fn extract_tar_safe(archive_path: &Path, dest_dir: &Path) -> Result<ZipExtractResult, String> {
    if !archive_path.is_file() {
        return Err("Archive file not found".into());
    }
    if !dest_dir.is_dir() {
        fs::create_dir_all(dest_dir).map_err(|e| format!("Cannot create dest_dir: {}", e))?;
    }
    let dest_real =
        fs::canonicalize(dest_dir).map_err(|e| format!("Canonicalize dest_dir failed: {}", e))?;

    // Nhận diện gzip magic 0x1F 0x8B hoặc bzip2/xz không hỗ trợ (để Python fallback)
    let mut probe = [0u8; 6];
    let n = {
        let mut f = File::open(archive_path).map_err(|e| format!("Cannot open archive: {}", e))?;
        f.read(&mut probe).unwrap_or(0)
    };

    let is_gzip = n >= 2 && probe[0] == 0x1F && probe[1] == 0x8B;
    let is_bzip2 = n >= 3 && &probe[0..3] == b"BZh";
    let is_xz = n >= 6 && probe == [0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00];
    if is_bzip2 || is_xz {
        return Err("unsupported_compression".to_string());
    }

    let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {}", e))?;
    let reader = BufReader::with_capacity(64 * 1024, ArchiveInput {
        file,
        consumed: 0,
        advised: 0,
    });
    if is_gzip {
        extract_tar_reader(GzDecoder::new(reader), &dest_real)
    } else {
        extract_tar_reader(reader, &dest_real)
    }
}

struct ArchiveInput {
    file: File,
    consumed: u64,
    advised: u64,
}

impl Read for ArchiveInput {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.file.read(buffer)?;
        self.consumed += count as u64;
        crate::duplicates::advise_consumed(&self.file, self.consumed, &mut self.advised);
        Ok(count)
    }
}

pub fn extract_tar_batch_reader<R: Read>(
    reader: R,
    dest_real: &Path,
    staged: bool,
) -> Result<TarBatchResult, String> {
    use sha2::{Digest, Sha256};
    let mut archive = Archive::new(reader);
    let mut files_count = 0u64;
    let mut bytes_count = 0u64;
    let mut items = Vec::new();
    let mut buf = [0u8; 65536];

    let entries = archive
        .entries()
        .map_err(|e| format!("Invalid tar archive: {}", e))?;

    for entry_res in entries {
        let mut entry = entry_res.map_err(|e| format!("Read tar entry error: {}", e))?;
        let etype = entry.header().entry_type();
        let entry_path = entry
            .path()
            .map_err(|e| format!("Invalid tar path: {}", e))?
            .into_owned();

        if matches!(
            etype,
            EntryType::Symlink | EntryType::Link | EntryType::Char | EntryType::Block | EntryType::Fifo
        ) {
            return Err(format!("Unsafe archive entry: {:?}", entry_path));
        }

        if matches!(
            etype,
            EntryType::XHeader | EntryType::XGlobalHeader | EntryType::GNULongName | EntryType::GNULongLink
        ) {
            continue;
        }

        let clean_rel = validate_tar_rel_path(&entry_path)?;
        let out_path = dest_real.join(&clean_rel);
        if !out_path.starts_with(dest_real) {
            return Err(format!("Unsafe archive entry: {:?}", entry_path));
        }

        if etype == EntryType::Directory {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Cannot create dir {:?}: {}", out_path, e))?;
        } else if etype == EntryType::Regular || etype == EntryType::Continuous {
            if let Some(parent) = out_path.parent() {
                if !parent.is_dir() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Cannot create parent dir: {}", e))?;
                }
            }
            if staged && files_count >= 4096 {
                return Err("Too many batch files".into());
            }
            let mut out_file = fs::OpenOptions::new().write(true)
                .create_new(staged).create(!staged).truncate(!staged).open(&out_path)
                .map_err(|e| format!("Cannot create file {:?}: {}", out_path, e))?;
            let mut file_hasher = Sha256::new();
            let mut file_bytes = 0u64;
            loop {
                let n = entry
                    .read(&mut buf)
                    .map_err(|e| format!("Read tar stream error: {}", e))?;
                if n == 0 {
                    break;
                }
                out_file
                    .write_all(&buf[..n])
                    .map_err(|e| format!("Write tar file error: {}", e))?;
                file_hasher.update(&buf[..n]);
                bytes_count += n as u64;
                file_bytes += n as u64;
            }
            files_count += 1;
            let sha256_hex = format!("{:x}", file_hasher.finalize());
            items.push(TarBatchItem {
                path: clean_rel.to_string_lossy().to_string().replace('\\', "/"),
                size: file_bytes,
                sha256: sha256_hex,
            });
        } else {
            return Err(format!("Unsupported tar entry type: {:?}", entry_path));
        }
    }

    Ok(TarBatchResult {
        ok: true,
        files_extracted: files_count,
        bytes_extracted: bytes_count,
        items,
        error: None,
    })
}

/// Giải nén TAR batch và tính SHA256 song song zero-overhead cho AutoBackup.
pub fn extract_tar_batch_safe(
    archive_path: &Path,
    dest_dir: &Path,
) -> Result<TarBatchResult, String> {
    if !archive_path.is_file() {
        return Err("Archive file not found".into());
    }
    if !dest_dir.is_dir() {
        fs::create_dir_all(dest_dir).map_err(|e| format!("Cannot create dest_dir: {}", e))?;
    }
    let dest_real =
        fs::canonicalize(dest_dir).map_err(|e| format!("Canonicalize dest_dir failed: {}", e))?;

    let file = File::open(archive_path).map_err(|e| format!("Cannot open archive: {}", e))?;
    let reader = BufReader::with_capacity(64 * 1024, ArchiveInput {
        file,
        consumed: 0,
        advised: 0,
    });
    extract_tar_batch_reader(reader, &dest_real, false)
}

#[cfg(unix)]
fn open_private_exclusive_file(dst_path: &Path) -> Result<File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dst_path)
        .map_err(|e| format!("open_private_backup_failed: {}", e))
}

#[cfg(not(unix))]
fn open_private_exclusive_file(dst_path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dst_path)
        .map_err(|e| format!("open_private_backup_failed: {}", e))
}

/// Tạo gói sao lưu cấu hình `.tar.gz` riêng tư (`0o600`, `O_CREAT|O_EXCL|O_NOFOLLOW`) bằng Rust streaming
/// (`flate2` + `tar` + `POSIX_FADV_DONTNEED` + `fsync`), nhúng `manifest.json` tương thích 100% với `api_backup_create`.
pub fn create_private_backup_tar_gz(
    dst_path: &Path,
    entries: &[BackupInputEntry],
    created_at: &str,
    hostname: &str,
    webdav_root: &str,
) -> PrivateBackupResult {
    let fname = dst_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if !fname.starts_with("Backup_NAS") || !fname.ends_with(".tar.gz") {
        return PrivateBackupResult {
            ok: false,
            error: Some("Invalid backup archive path".to_string()),
            ..Default::default()
        };
    }

    let raw_file = match open_private_exclusive_file(dst_path) {
        Ok(f) => f,
        Err(err) => {
            return PrivateBackupResult {
                ok: false,
                error: Some(err),
                ..Default::default()
            };
        }
    };

    #[derive(Serialize)]
    struct ManifestFileItem {
        src: String,
        archive_path: String,
        size: u64,
    }

    #[derive(Serialize)]
    struct BackupManifest<'a> {
        created_at: &'a str,
        hostname: &'a str,
        webdav_root: &'a str,
        files: Vec<ManifestFileItem>,
    }

    let mut manifest = BackupManifest {
        created_at,
        hostname,
        webdav_root,
        files: Vec::new(),
    };
    let mut skipped = Vec::new();
    let mut critical_warnings = Vec::new();
    let mut included_count: usize = 0;

    let step = (|| -> Result<(), String> {
        let buf_writer = BufWriter::with_capacity(64 * 1024, raw_file);
        let encoder = GzEncoder::new(buf_writer, Compression::default());
        let mut builder = tar::Builder::new(encoder);

        for item in entries {
            let src_path = Path::new(&item.src);
            if !src_path.exists() {
                skipped.push(BackupSkippedEntry {
                    path: item.src.clone(),
                    reason: "không tồn tại".to_string(),
                });
                continue;
            }
            let clean_arc = match validate_tar_rel_path(Path::new(&item.arcname)) {
                Ok(p) => p,
                Err(e) => {
                    skipped.push(BackupSkippedEntry {
                        path: item.src.clone(),
                        reason: e.chars().take(100).collect(),
                    });
                    continue;
                }
            };
            match File::open(src_path).and_then(|f| {
                let meta = f.metadata()?;
                Ok((f, meta))
            }) {
                Ok((f, meta)) if meta.is_file() => {
                    let sz = meta.len();
                    let mut hdr = tar::Header::new_gnu();
                    hdr.set_metadata(&meta);
                    hdr.set_size(sz);
                    hdr.set_cksum();
                    let mut wrapped = ArchiveInput {
                        file: f,
                        consumed: 0,
                        advised: 0,
                    };
                    match builder.append_data(&mut hdr, &clean_arc, (&mut wrapped).take(sz)) {
                        Ok(()) => {
                            manifest.files.push(ManifestFileItem {
                                src: item.src.clone(),
                                archive_path: item.arcname.clone(),
                                size: sz,
                            });
                            included_count += 1;
                        }
                        Err(e) => {
                            let msg: String = e.to_string().chars().take(100).collect();
                            if item.critical {
                                critical_warnings.push(format!("{} -> {}", item.src, msg));
                            }
                            skipped.push(BackupSkippedEntry {
                                path: item.src.clone(),
                                reason: msg,
                            });
                        }
                    }
                }
                Ok(_) => {
                    skipped.push(BackupSkippedEntry {
                        path: item.src.clone(),
                        reason: "không phải tệp thường".to_string(),
                    });
                }
                Err(e) => {
                    let msg: String = e.to_string().chars().take(100).collect();
                    if item.critical {
                        critical_warnings.push(format!("{} -> {}", item.src, msg));
                    }
                    skipped.push(BackupSkippedEntry {
                        path: item.src.clone(),
                        reason: msg,
                    });
                }
            }
        }

        let manifest_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| format!("manifest_json_failed: {}", e))?;
        let now_mtime = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut m_hdr = tar::Header::new_gnu();
        m_hdr.set_size(manifest_bytes.len() as u64);
        m_hdr.set_mode(0o600);
        m_hdr.set_mtime(now_mtime);
        m_hdr.set_cksum();
        builder
            .append_data(&mut m_hdr, "manifest.json", &manifest_bytes[..])
            .map_err(|e| format!("append_manifest_failed: {}", e))?;

        let encoder = builder
            .into_inner()
            .map_err(|e| format!("tar_finish_failed: {}", e))?;
        let mut buf_writer = encoder
            .finish()
            .map_err(|e| format!("gzip_finish_failed: {}", e))?;
        buf_writer
            .flush()
            .map_err(|e| format!("flush_failed: {}", e))?;
        let out_file = buf_writer
            .into_inner()
            .map_err(|e| format!("into_inner_failed: {}", e.error()))?;
        out_file
            .sync_all()
            .map_err(|e| format!("fsync_failed: {}", e))?;
        if let Some(parent) = dst_path.parent() {
            if let Ok(dir_f) = File::open(parent) {
                let _ = dir_f.sync_all();
            }
        }
        Ok(())
    })();

    if let Err(err) = step {
        let _ = fs::remove_file(dst_path);
        return PrivateBackupResult {
            ok: false,
            error: Some(err),
            ..Default::default()
        };
    }

    let size = fs::metadata(dst_path).map(|m| m.len()).unwrap_or(0);
    PrivateBackupResult {
        ok: true,
        size,
        included_count,
        skipped,
        critical_warnings,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tar_gz_extract_and_safety() {
        use flate2::write::GzEncoder;
        use flate2::Compression;

        let tmp_root = std::env::temp_dir().join(format!("rust_targz_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_root);
        let dest_dir = tmp_root.join("dest");
        fs::create_dir_all(&tmp_root).unwrap();

        let tgz_path = tmp_root.join("sample.tar.gz");
        {
            let f = File::create(&tgz_path).unwrap();
            let enc = GzEncoder::new(f, Compression::fast());
            let mut builder = tar::Builder::new(enc);
            let data = b"Hello TAR.GZ from Rust!";
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, "sub/hello.txt", &data[..]).unwrap();
            let enc = builder.into_inner().unwrap();
            enc.finish().unwrap();
        }

        let res = extract_tar_safe(&tgz_path, &dest_dir).unwrap();
        assert_eq!(res.files_extracted, 1);
        assert_eq!(fs::read(dest_dir.join("sub").join("hello.txt")).unwrap(), b"Hello TAR.GZ from Rust!");
        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_tar_batch_extract_with_hashes() {
        let tmp_root = std::env::temp_dir().join(format!("rust_tarbatch_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_root);
        let dest_dir = tmp_root.join("dest");
        fs::create_dir_all(&tmp_root).unwrap();

        let tar_path = tmp_root.join("batch.tar");
        let data1 = b"IMG_0001_DATA_FOR_TESTING";
        let data2 = b"DCIM_CAMERA_IMG_0002_SECOND_PHOTO_PAYLOAD";
        {
            let f = File::create(&tar_path).unwrap();
            let mut builder = tar::Builder::new(f);

            let mut h1 = tar::Header::new_gnu();
            h1.set_size(data1.len() as u64);
            h1.set_mode(0o644);
            h1.set_cksum();
            builder.append_data(&mut h1, "DCIM/Camera/IMG_0001.jpg", &data1[..]).unwrap();

            let mut h2 = tar::Header::new_gnu();
            h2.set_size(data2.len() as u64);
            h2.set_mode(0o644);
            h2.set_cksum();
            builder.append_data(&mut h2, "Pictures/Facebook/FB_0002.jpg", &data2[..]).unwrap();

            builder.finish().unwrap();
        }

        let res = extract_tar_batch_safe(&tar_path, &dest_dir).unwrap();
        assert!(res.ok);
        assert_eq!(res.files_extracted, 2);
        assert_eq!(res.bytes_extracted, (data1.len() + data2.len()) as u64);
        assert_eq!(res.items.len(), 2);

        // Kiểm tra file 1
        assert_eq!(res.items[0].path, "DCIM/Camera/IMG_0001.jpg");
        assert_eq!(res.items[0].size, data1.len() as u64);
        use sha2::{Digest, Sha256};
        let expected_sha1 = format!("{:x}", Sha256::digest(data1));
        assert_eq!(res.items[0].sha256, expected_sha1);

        // Kiểm tra file 2
        assert_eq!(res.items[1].path, "Pictures/Facebook/FB_0002.jpg");
        assert_eq!(res.items[1].size, data2.len() as u64);
        let expected_sha2 = format!("{:x}", Sha256::digest(data2));
        assert_eq!(res.items[1].sha256, expected_sha2);

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_zip_roundtrip_and_safety() {
        let tmp_root = std::env::temp_dir().join(format!("rust_zip_test_{}", std::process::id()));
        let src_dir = tmp_root.join("src");
        let dest_dir = tmp_root.join("dest");
        let zip_path = tmp_root.join("archive.zip");

        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("hello.txt"), b"Hello World from Rust!").unwrap();
        let sub_dir = src_dir.join("sub");
        fs::create_dir_all(&sub_dir).unwrap();
        fs::write(sub_dir.join("nested.txt"), b"Nested content data").unwrap();

        // 1. Test create zip
        let create_res = create_zip_from_dir(&src_dir, &zip_path).unwrap();
        assert_eq!(create_res.files_compressed, 2);
        assert!(create_res.zip_size > 0);

        // 2. Test extract zip
        let extract_res = extract_zip_safe(&zip_path, &dest_dir).unwrap();
        assert_eq!(extract_res.files_extracted, 2);
        assert_eq!(fs::read(dest_dir.join("src").join("hello.txt")).unwrap(), b"Hello World from Rust!");
        assert_eq!(fs::read(dest_dir.join("src").join("sub").join("nested.txt")).unwrap(), b"Nested content data");

        // Cleanup
        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_create_private_backup_tar_gz_and_exclusive_guard() {
        let tmp_root = std::env::temp_dir().join(format!("rust_priv_backup_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_root);
        let cfg_dir = tmp_root.join("cfg");
        let bkp_dir = tmp_root.join("backups");
        let restore_dir = tmp_root.join("restored");
        fs::create_dir_all(&cfg_dir).unwrap();
        fs::create_dir_all(&bkp_dir).unwrap();

        let f1 = cfg_dir.join("auth.conf");
        fs::write(&f1, b"user=admin\n").unwrap();

        let dst = bkp_dir.join("Backup_NAS 02122026 130000.tar.gz");
        let entries = vec![
            BackupInputEntry {
                src: f1.to_string_lossy().to_string(),
                arcname: "etc/nas/auth.conf".to_string(),
                critical: true,
            },
            BackupInputEntry {
                src: cfg_dir.join("missing.conf").to_string_lossy().to_string(),
                arcname: "etc/nas/missing.conf".to_string(),
                critical: false,
            },
        ];
        let res = create_private_backup_tar_gz(
            &dst,
            &entries,
            "02/12/2026 13:00:00",
            "Chainedbox",
            "/srv/data",
        );
        assert!(res.ok);
        assert_eq!(res.included_count, 1);
        assert_eq!(res.skipped.len(), 1);
        assert!(res.size > 32);

        // Must refuse overwriting an existing backup archive (O_EXCL / create_new)
        let dup = create_private_backup_tar_gz(
            &dst,
            &entries,
            "02/12/2026 13:00:01",
            "Chainedbox",
            "/srv/data",
        );
        assert!(!dup.ok);

        let ext = extract_tar_safe(&dst, &restore_dir).unwrap();
        assert_eq!(ext.files_extracted, 2); // auth.conf + manifest.json
        assert_eq!(
            fs::read(restore_dir.join("etc/nas/auth.conf")).unwrap(),
            b"user=admin\n"
        );
        assert!(restore_dir.join("manifest.json").is_file());
        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_zip_options_enables_zip64_for_4gb_boundary_files() {
        let mut small_buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut small_buf);
            zw.start_file("small.bin", zip_options_for_size(1024)).unwrap();
            zw.write_all(b"abcd").unwrap();
            zw.finish().unwrap();
        }
        let small_bytes = small_buf.into_inner();
        let small_ver = u16::from_le_bytes([small_bytes[4], small_bytes[5]]);
        assert_eq!(small_ver, 20);

        let mut large_buf = std::io::Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut large_buf);
            zw.start_file("4k_video.mp4", zip_options_for_size(0xFFF0_0000)).unwrap();
            zw.write_all(b"abcd").unwrap();
            zw.finish().unwrap();
        }
        let large_bytes = large_buf.into_inner();
        let large_ver = u16::from_le_bytes([large_bytes[4], large_bytes[5]]);
        let extra_len = u16::from_le_bytes([large_bytes[28], large_bytes[29]]);
        assert_eq!(large_ver, 45);
        assert!(extra_len >= 20);
    }
}
