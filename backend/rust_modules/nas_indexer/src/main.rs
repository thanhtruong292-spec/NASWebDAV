use serde::Deserialize;
use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::process::exit;

fn run_verify(db_path: &str, ground_truth_path: &str) {
    let mut rust_output = Vec::new();
    match nas_indexer_core::stream_fast_index(db_path, &mut rust_output) {
        Ok(count) => {
            println!("Rust streamed {} files successfully ({} bytes).", count, rust_output.len());
        }
        Err(e) => {
            eprintln!("Error streaming from DB: {}", e);
            exit(1);
        }
    }

    let ground_truth_bytes = match fs::read(ground_truth_path) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("Failed to read ground truth file {}: {}", ground_truth_path, e);
            exit(1);
        }
    };

    println!("Ground truth size: {} bytes", ground_truth_bytes.len());
    println!("Rust output size:   {} bytes", rust_output.len());

    // So sánh cấu trúc JSON (để bỏ qua khác biệt nhỏ về whitespace nếu có)
    let parsed_truth: serde_json::Value = match serde_json::from_slice(&ground_truth_bytes) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("Ground truth JSON invalid: {}", e);
            exit(1);
        }
    };

    let parsed_rust: serde_json::Value = match serde_json::from_slice(&rust_output) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("Rust output JSON invalid: {}", e);
            exit(1);
        }
    };

    if parsed_truth == parsed_rust {
        println!("\n✅ SEMANTIC PARITY SUCCESS: Rust output matches Python ground-truth 100%!");
    } else {
        eprintln!("\n❌ MISMATCH: Rust output differs from Python ground truth!");
        exit(1);
    }

    // Kiểm tra độ khớp chuỗi
    if rust_output == ground_truth_bytes {
        println!("✅ EXACT BYTE-FOR-BYTE PARITY: 100% identical byte stream!");
    } else {
        println!("ℹ️  Notice: Byte stream has minor whitespace differences, but semantic JSON is 100% identical.");
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: nas_indexer <verify <db_path> <ground_truth.json> | stream <db_path>>");
        exit(1);
    }

    match args[1].as_str() {
        "verify" => {
            if args.len() < 4 {
                eprintln!("Usage: nas_indexer verify <db_path> <ground_truth.json>");
                exit(1);
            }
            run_verify(&args[2], &args[3]);
        }
        "stream" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_indexer stream <db_path>");
                exit(1);
            }
            let stdout = io::stdout();
            let handle = BufWriter::with_capacity(65536, stdout.lock());
            if let Err(e) = nas_indexer_core::stream_fast_index(&args[2], handle) {
                eprintln!("Stream error: {}", e);
                exit(1);
            }
        }
        "search" => {
            if args.len() < 4 {
                eprintln!("Usage: nas_indexer search <db_path> <query> [root_param] [limit]");
                exit(1);
            }
            let root = args.get(4).map(|s| s.as_str()).unwrap_or("");
            let limit = args
                .get(5)
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(300);
            match nas_indexer_core::search_file_index(&args[2], &args[3], root, limit) {
                Ok(rows) => {
                    if let Ok(json) = serde_json::to_string(&rows) {
                        println!("{}", json);
                    }
                }
                Err(e) => {
                    eprintln!("Search error: {}", e);
                    exit(1);
                }
            }
        }
        "build-fts" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_indexer build-fts <db_path>");
                exit(1);
            }
            match nas_indexer_core::build_fts_index(&args[2]) {
                Ok(count) => println!("Built FTS5 trigram index for {} rows.", count),
                Err(e) => {
                    eprintln!("Build FTS error: {}", e);
                    exit(1);
                }
            }
        }
        "storage-summary" => {
            if args.len() < 3 {
                eprintln!("Usage: nas_indexer storage-summary <db_path>");
                exit(1);
            }
            match nas_indexer_core::compute_storage_summary(&args[2]) {
                Ok(summary) => {
                    println!("{}", serde_json::to_string(&summary).unwrap_or_else(|_| "{}".to_string()));
                }
                Err(e) => {
                    eprintln!("Storage summary error: {}", e);
                    exit(1);
                }
            }
        }
        "scan-photo-tags" => {
            if args.len() < 4 {
                eprintln!("Usage: nas_indexer scan-photo-tags <db_path> <expected_root> [ai_tags_json] [now_secs] [freshness_secs] [generated_at]");
                exit(1);
            }
            let ai_tags = args.get(4).map(|s| s.as_str()).unwrap_or("");
            let now_secs = args.get(5).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
            let freshness_secs = args.get(6).and_then(|s| s.parse::<f64>().ok()).unwrap_or(300.0);
            let generated_at = args.get(7).map(|s| s.as_str()).unwrap_or("");
            let out = match nas_indexer_core::scan_photo_tags(
                &args[2],
                &args[3],
                ai_tags,
                now_secs,
                freshness_secs,
                generated_at,
            ) {
                Ok(res) => serde_json::to_string(&res)
                    .unwrap_or_else(|e| serde_json::json!({"success": false, "error": e.to_string()}).to_string()),
                Err(err_msg) => serde_json::json!({"success": false, "error": err_msg}).to_string(),
            };
            println!("{}", out);
        }
        "rpc" => {
            run_rpc_loop();
        }
        "duplicate-cache-export" | "duplicate-cache-import" => {
            if args.len() != 7 {
                eprintln!("Usage: nas_indexer duplicate-cache-<export|import> <db> <tsv> <prefix> <scanned_at> <timeout_ms>");
                exit(1);
            }
            let (Ok(scanned_at), Ok(timeout_ms)) = (args[5].parse(), args[6].parse()) else {
                eprintln!("Invalid duplicate cache timestamp or timeout");
                exit(1);
            };
            use nas_indexer_core::duplicate_cache::{export_cache, import_cache};
            let result = if args[1] == "duplicate-cache-export" {
                export_cache(&args[2], &args[3], &args[4], timeout_ms)
            } else {
                import_cache(&args[2], &args[3], &args[4], scanned_at, timeout_ms)
            };
            match result {
                Ok(count) => println!("{count}"),
                Err(error) => {
                    eprintln!("Duplicate cache transfer failed: {error}");
                    exit(1);
                }
            }
        }
        "duplicate-manifest" => {
            if args.len() != 10 {
                eprintln!("Usage: nas_indexer duplicate-manifest <db> <root> <boundary> <scope> <output> <generation> <revision> <timeout_ms>");
                exit(1);
            }
            let (Ok(generation), Ok(revision), Ok(timeout)) =
                (args[7].parse(), args[8].parse(), args[9].parse())
            else {
                eprintln!("Invalid catalogue snapshot or timeout");
                exit(1);
            };
            use std::path::Path;
            match nas_indexer_core::duplicate_manifest::write_manifest(
                &args[2], Path::new(&args[3]), &args[4], &args[5], Path::new(&args[6]),
                (generation, revision), timeout,
            ) {
                Ok(Some(count)) => println!("{count}"),
                Ok(None) => exit(3),
                Err(error) => {
                    eprintln!("{error}");
                    exit(1);
                }
            }
        }
        "catalogue-pass-capability" => {
            println!("1");
        }
        "catalogue-pass" => {
            if let Err(err) = nas_indexer_core::catalogue_worker::run_catalogue_pass_stdio() {
                eprintln!("{}", err);
                exit(1);
            }
        }
        "orphan-hash-plan" => {
            if args.len() != 5 {
                eprintln!("Usage: nas_indexer orphan-hash-plan <db_path> <base_dir> <smb_roots_json>");
                exit(1);
            }
            let smb_roots: Vec<String> = serde_json::from_str(&args[4]).unwrap_or_else(|_| {
                eprintln!("Invalid SMB roots");
                exit(1);
            });
            match nas_indexer_core::orphan_prune::plan_orphan_hashes(&args[2], &args[3], &smb_roots) {
                Ok(plan) => match serde_json::to_string(&plan) {
                    Ok(json) => println!("{}", json),
                    Err(err) => {
                        eprintln!("Cannot serialize orphan hash plan: {}", err);
                        exit(1);
                    }
                },
                Err(err) => {
                    eprintln!("Cannot plan orphan hash sweep: {}", err);
                    exit(1);
                }
            }
        }
        "orphan-thumb-plan" => {
            if args.len() < 4 || args.len() > 5 {
                eprintln!("Usage: nas_indexer orphan-thumb-plan <db_path> <base_dir> [thumb_dir_name]");
                exit(1);
            }
            let thumb_dir = args.get(4).map(|s| s.as_str()).unwrap_or(".thumbs");
            match nas_indexer_core::plan_orphan_thumbnails(&args[2], &args[3], thumb_dir, 3600) {
                Ok(Some((revision, names))) => println!("{}", serde_json::json!({
                    "catalogue_revision": revision, "names": names,
                })),
                Ok(None) => println!("null"),
                Err(err) => {
                    eprintln!("Cannot plan orphan thumbnail sweep: {}", err);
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

#[derive(Deserialize)]
struct RpcRequest {
    op: String,
    #[serde(default)]
    db_path: String,
    #[serde(default)]
    query: String,
    #[serde(default)]
    root: String,
    #[serde(default)]
    limit: i64,
    #[serde(default)]
    offset: i64,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    scope: String,
    #[serde(default = "default_neg_one")]
    start_ms: i64,
    #[serde(default = "default_neg_one")]
    end_ms: i64,
    #[serde(default)]
    expected_root: String,
    #[serde(default)]
    filter_mode: i64,
    #[serde(default)]
    now_secs: f64,
    #[serde(default)]
    freshness_secs: f64,
    #[serde(default)]
    tz_offset_secs: i64,
    #[serde(default)]
    exclude_path: String,
    #[serde(default)]
    target_hash: String,
    #[serde(default)]
    threshold: i64,
    #[serde(default)]
    after_path: String,
    #[serde(default)]
    job_name: String,
    #[serde(default)]
    cursor: String,
    #[serde(default = "default_true")]
    include_total: bool,
    #[serde(default)]
    expected_generation: Option<i64>,
    #[serde(default)]
    expected_revision: Option<i64>,
    #[serde(default)]
    new_revision: Option<i64>,
    #[serde(default)]
    directory_update: Option<nas_indexer_core::directory_update::DirectoryUpdate>,
    #[serde(default)]
    metrics_samples: Vec<nas_indexer_core::MetricSampleInput>,
    #[serde(default)]
    prune_old: bool,
    #[serde(default)]
    report_date: String,
    #[serde(default)]
    smb_roots: Vec<String>,
    #[serde(default)]
    thumb_dir_name: String,
    #[serde(default)]
    webdav_base: String,
}

fn default_true() -> bool {
    true
}

fn default_neg_one() -> i64 {
    -1
}

thread_local! {
    static DIRECTORY_SCAN: std::cell::RefCell<Option<(String, String, Vec<nas_indexer_core::dir_scanner::IndexedFileEntry>)>> =
        const { std::cell::RefCell::new(None) };
}

fn handle_rpc_request(req: RpcRequest) -> serde_json::Value {
    match req.op.as_str() {
        "ping" => serde_json::json!({"ok": true, "data": "pong"}),
        "search" => match nas_indexer_core::search::search_file_index_rpc(&req.db_path, &req.query, &req.root, req.limit) {
            Ok(rows) => serde_json::json!({"ok": true, "data": rows}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "search_verified" => match nas_indexer_core::search::search_file_index_verified_rpc(
            &req.db_path,
            &req.query,
            &req.root,
            req.limit,
            &req.expected_root,
            &req.webdav_base,
        ) {
            Ok(payload) => serde_json::json!({"ok": true, "data": payload}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "advance_fts_revision" => match nas_indexer_core::search::advance_fts_revision(
            &req.db_path,
            req.expected_generation.unwrap_or(0),
            req.expected_revision.unwrap_or(-1),
            req.new_revision.unwrap_or(0),
        ) {
            Ok(updated) => serde_json::json!({"ok": true, "data": updated}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "reconcile_directory" => match req.directory_update {
            Some(mut update) => {
                if update.cached_scan {
                    let cached = DIRECTORY_SCAN.with(|slot| slot.borrow_mut().take());
                    match cached {
                        Some((path, parent, mut entries)) if parent == req.after_path && path == update.scan_path => {
                            entries.append(&mut update.entries);
                            update.entries = entries;
                        }
                        _ => return serde_json::json!({"ok": true, "data": {"error": "directory scan cache lost"}}),
                    }
                }
                match nas_indexer_core::directory_update::reconcile(
                &req.db_path, &req.root, &req.after_path, update,
            ) {
                Ok(applied) => serde_json::json!({"ok": true, "data": {"applied": applied}}),
                Err(error) => serde_json::json!({"ok": true, "data": {"error": error.to_string()}}),
                }
            },
            None => serde_json::json!({"ok": false, "error": "missing directory update"}),
        },
        "prepare_directory_scan" => match nas_indexer_core::scan_directory_entries(&req.root, &req.after_path) {
            Ok(result) => {
                DIRECTORY_SCAN.with(|slot| *slot.borrow_mut() =
                    Some((req.root, req.after_path, result.entries)));
                serde_json::json!({"ok": true, "data": {"special": result.special}})
            }
            Err(error) => serde_json::json!({"ok": false, "error": error}),
        },
        "scan_directory" => match nas_indexer_core::scan_directory_entries(&req.root, &req.after_path) {
            Ok(result) => serde_json::json!({"ok": true, "data": result}),
            Err(error) => serde_json::json!({"ok": false, "error": error}),
        },
        "storage_summary" => match nas_indexer_core::compute_storage_summary(&req.db_path) {
            Ok(summary) => serde_json::json!({"ok": true, "data": summary}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "top_dirs_usage" => match nas_indexer_core::query_top_dirs_and_counts(&req.db_path, &req.expected_root) {
            Ok(res) => serde_json::json!({"ok": true, "data": res}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "media_page" => match nas_indexer_core::search::with_rpc_read_connection(
            &req.db_path,
            |conn, _| nas_indexer_core::catalogue_pages::query_media_page_connected(
                conn,
                &req.db_path,
                &req.after_path,
                req.limit.max(0) as usize,
                req.include_total,
            ),
        ) {
            Ok(res) => serde_json::json!({"ok": true, "data": res}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "media_count_up_to" => match nas_indexer_core::count_media_up_to(&req.db_path, &req.after_path) {
            Ok(cnt) => serde_json::json!({"ok": true, "data": cnt}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "work_files_page" => match nas_indexer_core::query_work_files_page(
            &req.db_path,
            &req.expected_root,
            &req.job_name,
            &req.cursor,
            req.limit.max(1) as usize,
            req.include_total,
            req.expected_revision,
            req.now_secs,
            req.freshness_secs,
        ) {
            Ok(res) => serde_json::json!({"ok": true, "data": res}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "legacy_videos" => match nas_indexer_core::query_legacy_videos(
            &req.db_path,
            &req.expected_root,
            req.limit.max(0) as usize,
        ) {
            Ok(Some((revision, scanned, truncated, paths))) => serde_json::json!({
                "ok": true,
                "data": {"ready": true, "catalogue_revision": revision, "scanned": scanned, "truncated": truncated, "paths": paths}
            }),
            Ok(None) => serde_json::json!({"ok": true, "data": {"ready": false}}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "recent_media" => match nas_indexer_core::search::with_rpc_read_connection(
            &req.db_path,
            |conn, _| nas_indexer_core::media_queries::query_recent_media_connected(
                conn,
                &req.kind,
                &req.scope,
                req.limit.max(1) as usize,
            ),
        ) {
            Ok(items) => serde_json::json!({"ok": true, "data": items}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "photos_timeline" => match nas_indexer_core::search::with_rpc_read_connection(
            &req.db_path,
            |conn, _| nas_indexer_core::media_queries::query_photos_timeline_connected(
                conn,
                req.start_ms,
                req.end_ms,
                req.limit.max(1) as usize,
                req.offset.max(0) as usize,
            ),
        ) {
            Ok(res) => serde_json::json!({"ok": true, "data": res}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "smart_organize" => {
            let data = match nas_indexer_core::scan_smart_organize(
                &req.db_path,
                &req.expected_root,
                req.filter_mode.clamp(0, 2) as u8,
                req.now_secs,
                req.freshness_secs,
                req.tz_offset_secs,
            ) {
                Ok(res) => serde_json::to_value(res)
                    .unwrap_or_else(|e| serde_json::json!({"success": false, "error": e.to_string()})),
                Err(err_msg) => serde_json::json!({"success": false, "error": err_msg}),
            };
            serde_json::json!({"ok": true, "data": data})
        }
        "smart_organize_page" => {
            let data = match nas_indexer_core::query_smart_organize_candidates_page(
                &req.db_path,
                &req.expected_root,
                req.filter_mode.clamp(0, 2) as u8,
                &req.after_path,
                req.limit.max(1) as usize,
                req.expected_generation,
                req.expected_revision,
                req.now_secs,
                req.freshness_secs,
                req.tz_offset_secs,
            ) {
                Ok(res) => serde_json::to_value(res)
                    .unwrap_or_else(|e| serde_json::json!({"success": false, "error": e.to_string()})),
                Err(err_msg) => serde_json::json!({"success": false, "error": err_msg}),
            };
            serde_json::json!({"ok": true, "data": data})
        }
        "orphan_hash_plan" => match nas_indexer_core::orphan_prune::plan_orphan_hashes(
            &req.db_path,
            &req.expected_root,
            &req.smb_roots,
        ) {
            Ok(plan) => serde_json::json!({"ok": true, "data": plan}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "orphan_thumb_plan" => {
            let tdir = if req.thumb_dir_name.is_empty() {
                ".thumbs"
            } else {
                req.thumb_dir_name.as_str()
            };
            match nas_indexer_core::plan_orphan_thumbnails(&req.db_path, &req.expected_root, tdir, 3600) {
                Ok(Some((revision, names))) => serde_json::json!({
                    "ok": true,
                    "data": {"catalogue_revision": revision, "names": names}
                }),
                Ok(None) => serde_json::json!({"ok": true, "data": null}),
                Err(e) => serde_json::json!({"ok": false, "error": e}),
            }
        }
        "find_similar" => match nas_indexer_core::find_similar_fingerprints(
            &req.db_path,
            &req.exclude_path,
            &req.target_hash,
            req.threshold.clamp(0, 64) as u32,
            req.limit.max(1) as usize,
        ) {
            Ok(matches) => serde_json::json!({"ok": true, "data": matches}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "flush_metrics_batch" => match nas_indexer_core::flush_metrics_batch(&req.db_path, &req.metrics_samples, req.prune_old) {
            Ok(written) => serde_json::json!({"ok": true, "data": {"written": written}}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        "daily_report_stats" => match nas_indexer_core::compute_daily_report(&req.db_path, &req.report_date) {
            Ok(report) => serde_json::json!({"ok": true, "data": report}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        },
        other => serde_json::json!({"ok": false, "error": format!("unsupported_op:{}", other)}),
    }
}

fn run_rpc_loop() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let reader = BufReader::new(stdin.lock());
    let mut writer = io::BufWriter::new(stdout.lock());

    for line_res in reader.lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = match serde_json::from_str::<RpcRequest>(trimmed) {
            Ok(req) => catch_unwind(AssertUnwindSafe(|| handle_rpc_request(req)))
                .unwrap_or_else(|_| serde_json::json!({"ok": false, "error": "panic_in_rpc"})),
            Err(e) => serde_json::json!({"ok": false, "error": format!("invalid_json:{}", e)}),
        };
        if serde_json::to_writer(&mut writer, &resp).is_err() {
            break;
        }
        if writer.write_all(b"\n").is_err() || writer.flush().is_err() {
            break;
        }
    }
}
