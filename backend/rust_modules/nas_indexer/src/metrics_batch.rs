use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricSampleInput {
    #[serde(default)]
    pub timestamp: String,
    #[serde(default)]
    pub cpu_percent: f64,
    #[serde(default)]
    pub ram_percent: f64,
    #[serde(default)]
    pub cpu_temp: f64,
    #[serde(default)]
    pub hdd_temp: f64,
    #[serde(default)]
    pub net_rx_kbps: f64,
    #[serde(default)]
    pub net_tx_kbps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricAvgPeak {
    pub avg: f64,
    pub peak: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyNetworkTotals {
    pub total_download_mb: f64,
    pub total_upload_mb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyAlertCounts {
    pub errors: i64,
    pub warnings: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyReportResult {
    pub date: String,
    pub samples: usize,
    pub cpu: MetricAvgPeak,
    pub ram: MetricAvgPeak,
    pub cpu_temp: MetricAvgPeak,
    pub hdd_temp: MetricAvgPeak,
    pub network: DailyNetworkTotals,
    pub alerts: DailyAlertCounts,
    pub health_score: i64,
}

#[inline]
fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub fn calc_health_score(
    cpu_temp_peak: f64,
    hdd_temp_peak: f64,
    cpu_peak: f64,
    ram_peak: f64,
    error_count: i64,
) -> i64 {
    let mut score: i64 = 100;
    if cpu_temp_peak > 85.0 {
        score -= 25;
    } else if cpu_temp_peak > 75.0 {
        score -= 15;
    } else if cpu_temp_peak > 65.0 {
        score -= 5;
    }
    if hdd_temp_peak > 60.0 {
        score -= 20;
    } else if hdd_temp_peak > 50.0 {
        score -= 10;
    } else if hdd_temp_peak > 45.0 {
        score -= 5;
    }
    if cpu_peak > 90.0 {
        score -= 10;
    }
    if ram_peak > 90.0 {
        score -= 10;
    }
    if error_count > 10 {
        score -= 20;
    } else if error_count > 3 {
        score -= 10;
    } else if error_count > 0 {
        score -= 5;
    }
    score.clamp(0, 100)
}

/// Ghi gộp một lô mẫu metrics từ RAM ring-buffer vào SQLite trong 1 transaction duy nhất,
/// giảm 30–60 lần số lượt commit/fsync trên ổ cứng HDD 24/7.
pub fn flush_metrics_batch(
    db_path: &str,
    samples: &[MetricSampleInput],
    prune_old: bool,
) -> Result<usize, String> {
    if samples.is_empty() && !prune_old {
        return Ok(0);
    }
    let flags =
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut conn = Connection::open_with_flags(db_path, flags)
        .map_err(|e| format!("Failed to open metrics DB: {}", e))?;
    let _ = conn.busy_timeout(Duration::from_millis(10_000));

    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to begin metrics batch tx: {}", e))?;

    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS system_metrics_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            cpu_percent REAL,
            ram_percent REAL,
            cpu_temp REAL,
            hdd_temp REAL,
            net_rx_kbps REAL,
            net_tx_kbps REAL
        );
        CREATE TABLE IF NOT EXISTS system_temperature_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            cpu_temp REAL,
            hdd_temp REAL
        );",
    )
    .map_err(|e| format!("Failed to ensure metrics schema: {}", e))?;

    {
        let mut ins_metrics_ts = tx
            .prepare(
                "INSERT INTO system_metrics_history \
                 (timestamp, cpu_percent, ram_percent, cpu_temp, hdd_temp, net_rx_kbps, net_tx_kbps) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|e| format!("Prepare metrics insert (ts) failed: {}", e))?;
        let mut ins_metrics_now = tx
            .prepare(
                "INSERT INTO system_metrics_history \
                 (cpu_percent, ram_percent, cpu_temp, hdd_temp, net_rx_kbps, net_tx_kbps) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|e| format!("Prepare metrics insert (now) failed: {}", e))?;
        let mut ins_temp_ts = tx
            .prepare(
                "INSERT INTO system_temperature_history (timestamp, cpu_temp, hdd_temp) VALUES (?1, ?2, ?3)",
            )
            .map_err(|e| format!("Prepare temp insert (ts) failed: {}", e))?;
        let mut ins_temp_now = tx
            .prepare("INSERT INTO system_temperature_history (cpu_temp, hdd_temp) VALUES (?1, ?2)")
            .map_err(|e| format!("Prepare temp insert (now) failed: {}", e))?;

        for s in samples {
            let ts = s.timestamp.trim();
            if !ts.is_empty() {
                ins_metrics_ts
                    .execute(params![
                        ts,
                        s.cpu_percent,
                        s.ram_percent,
                        s.cpu_temp,
                        s.hdd_temp,
                        s.net_rx_kbps,
                        s.net_tx_kbps
                    ])
                    .map_err(|e| format!("Insert metrics (ts) failed: {}", e))?;
                if s.cpu_temp > 0.0 || s.hdd_temp > 0.0 {
                    ins_temp_ts
                        .execute(params![ts, s.cpu_temp, s.hdd_temp])
                        .map_err(|e| format!("Insert temp (ts) failed: {}", e))?;
                }
            } else {
                ins_metrics_now
                    .execute(params![
                        s.cpu_percent,
                        s.ram_percent,
                        s.cpu_temp,
                        s.hdd_temp,
                        s.net_rx_kbps,
                        s.net_tx_kbps
                    ])
                    .map_err(|e| format!("Insert metrics (now) failed: {}", e))?;
                if s.cpu_temp > 0.0 || s.hdd_temp > 0.0 {
                    ins_temp_now
                        .execute(params![s.cpu_temp, s.hdd_temp])
                        .map_err(|e| format!("Insert temp (now) failed: {}", e))?;
                }
            }
        }
    }

    if prune_old {
        let _ = tx.execute(
            "DELETE FROM system_metrics_history WHERE timestamp <= datetime('now', '-30 days')",
            [],
        );
        let _ = tx.execute(
            "DELETE FROM system_temperature_history WHERE timestamp <= datetime('now', '-30 days')",
            [],
        );
    }

    tx.commit()
        .map_err(|e| format!("Commit metrics batch failed: {}", e))?;
    Ok(samples.len())
}

/// Tổng hợp báo cáo sức khỏe 24h theo streaming trong Rust (không load hàng nghìn tuple vào Python).
pub fn compute_daily_report(
    db_path: &str,
    report_date: &str,
) -> Result<Option<DailyReportResult>, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags)
        .map_err(|e| format!("Failed to open DB for daily report: {}", e))?;
    let _ = conn.busy_timeout(Duration::from_millis(10_000));

    let has_metrics: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='system_metrics_history'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if has_metrics <= 0 {
        return Ok(None);
    }

    let mut samples: usize = 0;
    let (mut cpu_sum, mut cpu_cnt, mut cpu_peak) = (0.0f64, 0usize, 0.0f64);
    let (mut ram_sum, mut ram_cnt, mut ram_peak) = (0.0f64, 0usize, 0.0f64);
    let (mut cput_sum, mut cput_cnt, mut cput_peak) = (0.0f64, 0usize, 0.0f64);
    let (mut hddt_sum, mut hddt_cnt, mut hddt_peak) = (0.0f64, 0usize, 0.0f64);
    let (mut rx_sum, mut tx_sum) = (0.0f64, 0.0f64);

    let mut stmt = conn
        .prepare(
            "SELECT cpu_percent, ram_percent, cpu_temp, hdd_temp, net_rx_kbps, net_tx_kbps \
             FROM system_metrics_history WHERE date(timestamp) = ?1",
        )
        .map_err(|e| format!("Prepare daily metrics query failed: {}", e))?;
    let mut rows = stmt
        .query(params![report_date])
        .map_err(|e| format!("Execute daily metrics query failed: {}", e))?;

    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        samples += 1;
        if let Ok(Some(v)) = row.get::<_, Option<f64>>(0) {
            if v > 0.0 {
                cpu_sum += v;
                cpu_cnt += 1;
                if v > cpu_peak {
                    cpu_peak = v;
                }
            }
        }
        if let Ok(Some(v)) = row.get::<_, Option<f64>>(1) {
            if v > 0.0 {
                ram_sum += v;
                ram_cnt += 1;
                if v > ram_peak {
                    ram_peak = v;
                }
            }
        }
        if let Ok(Some(v)) = row.get::<_, Option<f64>>(2) {
            if v > 0.0 {
                cput_sum += v;
                cput_cnt += 1;
                if v > cput_peak {
                    cput_peak = v;
                }
            }
        }
        if let Ok(Some(v)) = row.get::<_, Option<f64>>(3) {
            if v > 0.0 {
                hddt_sum += v;
                hddt_cnt += 1;
                if v > hddt_peak {
                    hddt_peak = v;
                }
            }
        }
        if let Ok(Some(v)) = row.get::<_, Option<f64>>(4) {
            rx_sum += v;
        }
        if let Ok(Some(v)) = row.get::<_, Option<f64>>(5) {
            tx_sum += v;
        }
    }

    if samples == 0 {
        return Ok(None);
    }

    let mut errors: i64 = 0;
    let mut warnings: i64 = 0;
    let has_logs: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='system_logs'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if has_logs > 0 {
        if let Ok(mut log_stmt) = conn.prepare(
            "SELECT type, COUNT(*) FROM system_logs \
             WHERE date(timestamp) = ?1 AND type IN ('ERROR','WARNING') GROUP BY type",
        ) {
            if let Ok(mut log_rows) = log_stmt.query(params![report_date]) {
                while let Ok(Some(r)) = log_rows.next() {
                    let kind: String = r.get(0).unwrap_or_default();
                    let cnt: i64 = r.get(1).unwrap_or(0);
                    if kind == "ERROR" {
                        errors = cnt;
                    } else if kind == "WARNING" {
                        warnings = cnt;
                    }
                }
            }
        }
    }

    let cpu_avg = if cpu_cnt > 0 { round1(cpu_sum / cpu_cnt as f64) } else { 0.0 };
    let ram_avg = if ram_cnt > 0 { round1(ram_sum / ram_cnt as f64) } else { 0.0 };
    let cput_avg = if cput_cnt > 0 { round1(cput_sum / cput_cnt as f64) } else { 0.0 };
    let hddt_avg = if hddt_cnt > 0 { round1(hddt_sum / hddt_cnt as f64) } else { 0.0 };
    let cpu_peak_r = round1(cpu_peak);
    let ram_peak_r = round1(ram_peak);
    let cput_peak_r = round1(cput_peak);
    let hddt_peak_r = round1(hddt_peak);

    let health_score = calc_health_score(cput_peak_r, hddt_peak_r, cpu_peak_r, ram_peak_r, errors);

    Ok(Some(DailyReportResult {
        date: report_date.to_string(),
        samples,
        cpu: MetricAvgPeak { avg: cpu_avg, peak: cpu_peak_r },
        ram: MetricAvgPeak { avg: ram_avg, peak: ram_peak_r },
        cpu_temp: MetricAvgPeak { avg: cput_avg, peak: cput_peak_r },
        hdd_temp: MetricAvgPeak { avg: hddt_avg, peak: hddt_peak_r },
        network: DailyNetworkTotals {
            total_download_mb: round1(rx_sum * 60.0 / 1024.0),
            total_upload_mb: round1(tx_sum * 60.0 / 1024.0),
        },
        alerts: DailyAlertCounts { errors, warnings },
        health_score,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_flush_and_daily_report_parity() {
        let tmp = std::env::temp_dir().join(format!("nas_metrics_test_{}.db", std::process::id()));
        let db_str = tmp.to_string_lossy().to_string();
        let _ = std::fs::remove_file(&tmp);

        let batch = vec![
            MetricSampleInput {
                timestamp: "2026-11-27 10:00:00".to_string(),
                cpu_percent: 20.0,
                ram_percent: 40.0,
                cpu_temp: 48.0,
                hdd_temp: 36.0,
                net_rx_kbps: 512.0,
                net_tx_kbps: 256.0,
            },
            MetricSampleInput {
                timestamp: "2026-11-27 10:01:00".to_string(),
                cpu_percent: 30.0,
                ram_percent: 50.0,
                cpu_temp: 52.0,
                hdd_temp: 38.0,
                net_rx_kbps: 512.0,
                net_tx_kbps: 256.0,
            },
        ];
        let written = flush_metrics_batch(&db_str, &batch, true).unwrap();
        assert_eq!(written, 2);

        let rep = compute_daily_report(&db_str, "2026-11-27").unwrap().unwrap();
        assert_eq!(rep.samples, 2);
        assert_eq!(rep.cpu.avg, 25.0);
        assert_eq!(rep.cpu.peak, 30.0);
        assert_eq!(rep.hdd_temp.avg, 37.0);
        assert_eq!(rep.network.total_download_mb, 60.0);
        assert_eq!(rep.health_score, 100);

        let _ = std::fs::remove_file(&tmp);
    }
}
