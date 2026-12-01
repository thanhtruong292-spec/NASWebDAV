mod upload_digest;
use std::env;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::exit;

use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
struct CaseRecord {
    path: String,
    #[serde(default)]
    exists: bool,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    md5_1mb: Option<String>,
    #[serde(default)]
    sha256_full: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BatchInputItem {
    path: Option<String>,
    local_path: Option<String>,
}

fn compute_file_hashes(filepath: &str) -> CaseRecord {
    let path_obj = Path::new(filepath);
    if !path_obj.is_file() {
        return CaseRecord {
            path: filepath.to_string(),
            exists: false,
            size: 0,
            md5_1mb: None,
            sha256_full: None,
            error: Some("not_found".to_string()),
        };
    }

    let file = match File::open(path_obj) {
        Ok(f) => f,
        Err(_) => {
            return CaseRecord {
                path: filepath.to_string(),
                exists: false,
                size: 0,
                md5_1mb: None,
                sha256_full: None,
                error: Some("open_failed".to_string()),
            }
        }
    };

    let metadata = match file.metadata() {
        Ok(m) => m,
        Err(_) => {
            return CaseRecord {
                path: filepath.to_string(),
                exists: false,
                size: 0,
                md5_1mb: None,
                sha256_full: None,
                error: Some("metadata_failed".to_string()),
            }
        }
    };
    let file_size = metadata.len();

    // 1. MD5 of first 1MB (1,048,576 bytes)
    let mut reader = BufReader::new(match File::open(path_obj) {
        Ok(f) => f,
        Err(_) => {
            return CaseRecord {
                path: filepath.to_string(),
                exists: false,
                size: 0,
                md5_1mb: None,
                sha256_full: None,
                error: Some("open_failed".to_string()),
            }
        }
    });

    let mut md5_chunk = vec![0u8; 1_048_576];
    let bytes_read = match reader.read(&mut md5_chunk) {
        Ok(n) => n,
        Err(_) => 0,
    };
    let mut md5_hasher = Md5::new();
    md5_hasher.update(&md5_chunk[..bytes_read]);
    let md5_hex = hex::encode(md5_hasher.finalize());

    // 2. Full SHA256 (64KB buffer streaming)
    let mut sha_reader = BufReader::new(match File::open(path_obj) {
        Ok(f) => f,
        Err(_) => {
            return CaseRecord {
                path: filepath.to_string(),
                exists: false,
                size: 0,
                md5_1mb: None,
                sha256_full: None,
                error: Some("open_failed".to_string()),
            }
        }
    });

    let mut sha_hasher = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        match sha_reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => sha_hasher.update(&buffer[..n]),
            Err(_) => break,
        }
    }
    let sha256_hex = hex::encode(sha_hasher.finalize());

    CaseRecord {
        path: filepath.to_string(),
        exists: true,
        size: file_size,
        md5_1mb: Some(md5_hex),
        sha256_full: Some(sha256_hex),
        error: None,
    }
}

fn run_verify(jsonl_path: &str) {
    let file = match File::open(jsonl_path) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("Failed to open cases file {}: {}", jsonl_path, e);
            exit(1);
        }
    };

    let reader = BufReader::new(file);
    let mut passed = 0;
    let mut total = 0;

    for (idx, line_res) in reader.lines().enumerate() {
        let line = match line_res {
            Ok(l) => l,
            Err(e) => {
                eprintln!("Error reading line {}: {}", idx + 1, e);
                exit(1);
            }
        };

        if line.trim().is_empty() {
            continue;
        }

        total += 1;
        let expected: CaseRecord = match serde_json::from_str(&line) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("JSON parse error on line {}: {}", idx + 1, e);
                exit(1);
            }
        };

        let actual = compute_file_hashes(&expected.path);

        if expected.exists != actual.exists {
            eprintln!(
                "DIFF on case #{}: exists mismatch (expected {}, got {})",
                idx + 1,
                expected.exists,
                actual.exists
            );
            exit(1);
        }

        if expected.exists {
            if expected.size != actual.size {
                eprintln!(
                    "DIFF on case #{}: size mismatch (expected {}, got {})",
                    idx + 1,
                    expected.size,
                    actual.size
                );
                exit(1);
            }

            if expected.md5_1mb != actual.md5_1mb {
                eprintln!(
                    "DIFF on case #{}: md5_1mb mismatch!\n  Expected: {:?}\n  Actual:   {:?}",
                    idx + 1,
                    expected.md5_1mb,
                    actual.md5_1mb
                );
                exit(1);
            }

            if expected.sha256_full != actual.sha256_full {
                eprintln!(
                    "DIFF on case #{}: sha256_full mismatch!\n  Expected: {:?}\n  Actual:   {:?}",
                    idx + 1,
                    expected.sha256_full,
                    actual.sha256_full
                );
                exit(1);
            }
        }

        passed += 1;
        println!(
            "PASS case #{}: {} [size: {}B]",
            idx + 1,
            expected.path,
            actual.size
        );
    }

    println!(
        "\nVERIFICATION GATE SUCCESS: {}/{} cases verified byte-for-byte against Python ground-truth!",
        passed, total
    );
}

fn run_batch_stdin() {
    let mut input_str = String::new();
    if std::io::stdin().read_to_string(&mut input_str).is_err() {
        eprintln!("Failed to read stdin");
        exit(1);
    }

    let items: Vec<BatchInputItem> = match serde_json::from_str(&input_str) {
        Ok(it) => it,
        Err(_) => {
            eprintln!("Invalid JSON array");
            exit(1);
        }
    };

    let mut result = std::collections::HashMap::new();

    for item in items {
        if let (Some(url_path), Some(local_path)) = (item.path, item.local_path) {
            let record = compute_file_hashes(&local_path);
            if record.exists {
                if let Some(md5) = record.md5_1mb {
                    result.insert(url_path, md5);
                }
            }
        }
    }

    let output = serde_json::to_string(&result).unwrap_or_else(|_| "{}".to_string());
    println!("{}", output);
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: nas_hasher <verify <cases.jsonl> | batch | file <path>>");
        exit(1);
    }

    match args[1].as_str() {
        "usb-plan" => {
            if args.len() != 4 {
                eprintln!("Usage: nas_hasher usb-plan <source> <temporary-plan>");
                exit(1);
            }
            match nas_hasher_core::fs_scanner::build_usb_import_plan(
                Path::new(&args[2]), Path::new(&args[3]),
            ) {
                Ok(plan) => println!("{}", serde_json::to_string(&plan).unwrap()),
                Err(err) => {
                    eprintln!("USB plan: {}", err);
                    exit(1);
                }
            }
        }
        "usb-session-capability" => {
            println!("1");
        }
        "usb-session" => {
            if args.len() != 3 {
                eprintln!("Usage: nas_hasher usb-session <config.json>");
                exit(1);
            }
            if let Err(err) = nas_hasher_core::usb_session::run_usb_session_cli(Path::new(&args[2])) {
                eprintln!("USB session error: {}", err);
                exit(1);
            }
        }
        "verify" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_hasher verify <cases.jsonl>");
                exit(1);
            }
            run_verify(&args[2]);
        }
        "batch" => {
            run_batch_stdin();
        }
        "file" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_hasher file <path>");
                exit(1);
            }
            let record = compute_file_hashes(&args[2]);
            if let Ok(json) = serde_json::to_string(&record) {
                println!("{}", json);
            } else {
                exit(1);
            }
        }
        "extract-upload-tar-capability" => println!("1"),
        "extract-upload-tar-stdin" => {
            if args.len() != 3 {
                exit(1);
            }
            let input = std::io::stdin();
            let mut reader = input.lock();
            let result = nas_hasher_core::archive_worker::extract_tar_batch_reader(
                &mut reader, Path::new(&args[2]), true,
            );
            // The tar end marker can appear before the HTTP body ends.
            if std::io::copy(&mut reader, &mut std::io::sink()).is_err() {
                exit(1);
            }
            match result {
                Ok(parsed) => println!("{}", serde_json::to_string(&parsed).unwrap()),
                Err(error) => {
                    println!("{}", serde_json::json!({"ok":false,"error":error}));
                    exit(1);
                }
            }
        }
        "append-upload-capability" => println!("1"),
        "append-upload-stdin" => {
            use std::io::{Seek, SeekFrom, Write};
            let result = (|| -> Result<serde_json::Value, Box<dyn std::error::Error>> {
                if args.len() != 4 && args.len() != 6 {
                    return Err("expected staging path and offset".into());
                }
                let offset: u64 = args[3].parse()?;
                let mut options = std::fs::OpenOptions::new();
                options.write(true).create(offset == 0);
                #[cfg(target_os = "linux")]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).mode(0o600);
                }
                let mut file = options.open(&args[2])?;
                let meta = file.metadata()?;
                if !meta.is_file() || meta.len() != offset {
                    return Err("staging file or offset changed".into());
                }
                file.seek(SeekFrom::Start(offset))?;
                let mut input = std::io::stdin().lock();
                let mut digest = if let Some(state) = args.get(4) {
                    let state: upload_digest::UploadDigest = serde_json::from_str(state)?;
                    if !state.valid_at(offset) {
                        return Err("invalid upload digest checkpoint".into());
                    }
                    #[cfg(target_os = "linux")]
                    {
                        let expected: serde_json::Value = serde_json::from_str(&args[5])?;
                        if expected == upload_digest::file_identity(&meta) { Some(state) } else { None }
                    }
                    #[cfg(not(target_os = "linux"))]
                    { None }
                } else if offset == 0 {
                    Some(upload_digest::UploadDigest::new())
                } else {
                    None
                };
                let append = (|| -> std::io::Result<u64> {
                    let mut buf = [0; 65536];
                    let mut written = 0;
                    loop {
                        let n = input.read(&mut buf)?;
                        if n == 0 { break; }
                        file.write_all(&buf[..n])?;
                        if let Some(state) = digest.as_mut() {
                            state.update(&buf[..n]);
                        }
                        written += n as u64;
                    }
                    file.sync_data()?;
                    Ok(written)
                })();
                match append {
                    Ok(written) => {
                        let sha256 = digest.as_ref().map(|state| state.digest());
                        let identity = upload_digest::file_identity(&file.metadata()?);
                        Ok(serde_json::json!({"written": written, "state": digest, "sha256": sha256, "identity": identity}))
                    }
                    Err(err) => {
                        file.set_len(offset)?;
                        file.sync_data()?;
                        Err(err.into())
                    }
                }
            })();
            match result {
                Ok(result) => println!("{}", result),
                Err(err) => {
                    eprintln!("Upload staging failed: {}", err);
                    exit(1);
                }
            }
        }
        "sha256-stdin" => {
            let mut input = std::io::stdin().lock();
            let mut hash = Sha256::new();
            if let Err(error) = std::io::copy(&mut input, &mut hash) {
                eprintln!("Could not hash stdin: {error}");
                exit(1);
            }
            println!("{}", hex::encode(hash.finalize()));
        }
        "find-duplicates" | "find-duplicates-catalogue" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_hasher find-duplicates <root_dir> [min_size] [workers] [limit] [cache_in] [cache_out]");
                exit(1);
            }
            let min_size = args.get(3).and_then(|s| s.parse::<u64>().ok()).unwrap_or(1024);
            let workers = args.get(4).and_then(|s| s.parse::<usize>().ok()).unwrap_or(2);
            let limit = args.get(5).and_then(|s| s.parse::<usize>().ok()).unwrap_or(500);
            let cache_in = args.get(6).map(|s| s.as_str()).filter(|s| !s.is_empty());
            let cache_out = args.get(7).map(|s| s.as_str()).filter(|s| !s.is_empty());
            let progress_cb = |stage: i32, done: u64, total: u64, extra: u64, rel: &str| -> bool {
                let payload = serde_json::json!({
                    "stage": stage,
                    "done": done,
                    "total": total,
                    "extra": extra,
                    "file": rel,
                });
                eprintln!("PROGRESS:{}", payload);
                false
            };
            let result = if args[1] == "find-duplicates-catalogue" {
                let Some(manifest) = args.get(8).filter(|path| !path.is_empty()) else {
                    eprintln!("Missing duplicate catalogue manifest");
                    exit(1);
                };
                nas_hasher_core::find_duplicates_from_catalogue(
                    &args[2], min_size, workers, limit, cache_in, cache_out,
                    Some(&progress_cb), manifest,
                )
            } else {
                nas_hasher_core::find_duplicates_in_dir_with_cache(
                    &args[2], min_size, workers, limit, cache_in, cache_out, Some(&progress_cb),
                )
            };
            match result {
                Ok(report) => {
                    println!("{}", serde_json::to_string(&report).unwrap_or_else(|_| "{}".to_string()));
                }
                Err(e) => {
                    eprintln!("Duplicate scan error: {}", e);
                    exit(1);
                }
            }
        }
        "mp4-info" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_hasher mp4-info <video_path>");
                exit(1);
            }
            match nas_hasher_core::parse_mp4_header(Path::new(&args[2])) {
                Ok(info) => {
                    println!("{}", serde_json::to_string(&info).unwrap_or_else(|_| "{}".to_string()));
                }
                Err(e) => {
                    eprintln!("MP4 parse error: {}", e);
                    exit(1);
                }
            }
        }
        _ => {
            eprintln!("Unknown command: {}", args[1]);
            exit(1);
        }
    }
}
