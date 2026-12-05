use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopProcessEntry {
    pub name: String,
    pub cpu: f64,
    pub mem: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_system: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SysSnapshot {
    pub ok: bool,
    pub cpu_percent: f64,
    pub mem_total_bytes: u64,
    pub mem_available_bytes: u64,
    pub mem_used_bytes: u64,
    pub mem_percent: f64,
    pub uptime_seconds: u64,
    pub load_1m: f64,
    pub cpu_temp_c: Option<i32>,
    pub net_rx_bps: f64,
    pub net_tx_bps: f64,
    pub pwm_duty: Option<i64>,
    pub pwm_period: Option<i64>,
    pub pwm_enable: Option<i32>,
    pub hdd_idle_seconds: u64,
    pub hdd_reads_completed: u64,
    pub hdd_writes_completed: u64,
    pub hdd_ios_in_progress: u64,
    pub top_processes: Vec<TopProcessEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReclaimReport {
    pub ok: bool,
    pub killed_pids: Vec<u32>,
    pub removed_tmp_files: usize,
    pub dropped_caches: bool,
    pub mem_available_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartParsedInfo {
    pub standby: bool,
    pub serial_matched: bool,
    pub serial: String,
    pub smart_status: String,
    pub temp_c: Option<i32>,
    pub reallocated_sectors: Option<i64>,
    pub pending_sectors: Option<i64>,
    pub offline_uncorrectable: Option<i64>,
    pub udma_crc_err: Option<i64>,
    pub power_on_hours: Option<i64>,
    pub command_timeout: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemHealthProbe {
    pub ok: bool,
    pub tailscaled_alive: bool,
    pub nginx_alive: bool,
    pub hdd_mounted: bool,
    pub iface_has_ipv4: bool,
}

struct MonitorState {
    prev_cpu_total: u64,
    prev_cpu_idle: u64,
    has_cpu: bool,
    prev_net_rx: u64,
    prev_net_tx: u64,
    prev_net_at: Option<Instant>,
    block_sectors: HashMap<String, (u64, Instant)>,
    prev_proc_total_ticks: u64,
    prev_pid_ticks: HashMap<u32, u64>,
}

impl MonitorState {
    fn new() -> Self {
        Self {
            prev_cpu_total: 0,
            prev_cpu_idle: 0,
            has_cpu: false,
            prev_net_rx: 0,
            prev_net_tx: 0,
            prev_net_at: None,
            block_sectors: HashMap::new(),
            prev_proc_total_ticks: 0,
            prev_pid_ticks: HashMap::new(),
        }
    }
}

static MONITOR_STATE: Mutex<Option<MonitorState>> = Mutex::new(None);

const DEFAULT_EXCLUDED_SYSTEM_PROCS: &[&str] = &[
    "kworker",
    "systemd",
    "rcu",
    "migration",
    "ksoftirqd",
    "init",
    "kthreadd",
    "journald",
    "udevd",
    "dbus",
    "sshd",
    "getty",
    "cron",
    "syslog",
    "rsyslog",
    "networkmanager",
    "avahi",
    "polkit",
    "containeractions",
    "containerd",
    "dockerd",
    "php-fpm",
    "omv-engined",
    "anacron",
    "atd",
    "smartd",
    "watchdog",
    "ntpd",
    "tailscaled",
    "nginx",
    "nas_api_server",
    "nas_indexer",
    "nas_hasher",
    "rpcbind",
    "rngd",
    "sd-pam",
    "bash",
    "ps",
    "sh",
];

#[inline]
fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn read_trimmed(path: &str) -> Option<String> {
    fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

fn read_cpu_jiffies() -> Option<(u64, u64)> {
    let content = fs::read_to_string("/proc/stat").ok()?;
    let first = content.lines().next()?;
    if !first.starts_with("cpu ") {
        return None;
    }
    let mut vals = Vec::with_capacity(10);
    for tok in first.split_whitespace().skip(1) {
        if let Ok(v) = tok.parse::<u64>() {
            vals.push(v);
        }
    }
    if vals.len() < 4 {
        return None;
    }
    let total: u64 = vals.iter().sum();
    let idle = vals[3] + vals.get(4).copied().unwrap_or(0);
    Some((total, idle))
}

fn read_meminfo_bytes() -> (u64, u64) {
    let Ok(content) = fs::read_to_string("/proc/meminfo") else {
        return (0, 0);
    };
    let mut total_kb: u64 = 0;
    let mut avail_kb: Option<u64> = None;
    let mut free_kb: u64 = 0;
    for line in content.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest.split_whitespace().next().and_then(|s| s.parse().ok());
        } else if let Some(rest) = line.strip_prefix("MemFree:") {
            free_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
        }
        if total_kb > 0 && avail_kb.is_some() {
            break;
        }
    }
    (total_kb * 1024, avail_kb.unwrap_or(free_kb) * 1024)
}

fn read_uptime_and_load() -> (u64, f64) {
    let up = read_trimmed("/proc/uptime")
        .and_then(|s| s.split_whitespace().next().and_then(|v| v.parse::<f64>().ok()))
        .map(|v| v.max(0.0) as u64)
        .unwrap_or(0);
    let load = read_trimmed("/proc/loadavg")
        .and_then(|s| s.split_whitespace().next().and_then(|v| v.parse::<f64>().ok()))
        .unwrap_or(0.0);
    (up, load)
}

fn read_cpu_temp_c() -> Option<i32> {
    for idx in 0..6 {
        let base = format!("/sys/class/thermal/thermal_zone{}", idx);
        let ztype = read_trimmed(&format!("{}/type", base))
            .unwrap_or_default()
            .to_lowercase();
        if ztype.contains("cpu") || ztype.contains("soc") || ztype.contains("tsadc") {
            if let Some(raw) = read_trimmed(&format!("{}/temp", base))
                .and_then(|s| s.parse::<i32>().ok())
            {
                if raw > 1000 {
                    return Some(raw / 1000);
                } else if raw > 0 && raw < 150 {
                    return Some(raw);
                }
            }
        }
    }
    let raw = read_trimmed("/sys/class/thermal/thermal_zone0/temp")
        .and_then(|s| s.parse::<i32>().ok())?;
    if raw > 1000 {
        Some(raw / 1000)
    } else if raw > 0 && raw < 150 {
        Some(raw)
    } else {
        None
    }
}

/// Đọc nhiệt độ CPU dạng millidegree Celsius (ví dụ 45000 = 45°C) trực tiếp từ sysfs không glob/fork.
/// Trả về `-1` nếu không đọc được.
pub fn query_cpu_temp_mc() -> i32 {
    if !cfg!(target_os = "linux") {
        return -1;
    }
    for idx in 0..8 {
        let base = format!("/sys/class/thermal/thermal_zone{}", idx);
        let ztype = read_trimmed(&format!("{}/type", base))
            .unwrap_or_default()
            .to_lowercase();
        if ztype.contains("cpu")
            || ztype.contains("soc")
            || ztype.contains("tsadc")
            || ztype.contains("rockchip")
        {
            if let Some(raw) =
                read_trimmed(&format!("{}/temp", base)).and_then(|s| s.parse::<i32>().ok())
            {
                if raw > 1000 && raw < 150_000 {
                    return raw;
                } else if raw > 0 && raw < 150 {
                    return raw * 1000;
                }
            }
        }
    }
    if let Some(raw) =
        read_trimmed("/sys/class/thermal/thermal_zone0/temp").and_then(|s| s.parse::<i32>().ok())
    {
        if raw > 1000 && raw < 150_000 {
            return raw;
        } else if raw > 0 && raw < 150 {
            return raw * 1000;
        }
    }
    -1
}

fn unescape_mount_path(s: &str) -> String {
    s.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

fn check_mountpoint_in_proc_mounts(target_mount: &str) -> bool {
    let want = target_mount.trim().trim_end_matches('/');
    if want.is_empty() {
        return false;
    }
    let Ok(raw) = fs::read_to_string("/proc/mounts") else {
        return false;
    };
    for line in raw.lines() {
        let mut cols = line.split_whitespace();
        let _dev = cols.next();
        let Some(mnt_raw) = cols.next() else { continue };
        let mnt = unescape_mount_path(mnt_raw);
        let mnt_norm = mnt.trim_end_matches('/');
        if mnt_norm == want {
            return true;
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn check_iface_has_ipv4(iface: &str) -> bool {
    let name = iface.trim();
    if name.is_empty() || name.len() >= libc::IFNAMSIZ {
        return false;
    }
    unsafe {
        let sock = libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0);
        if sock < 0 {
            return false;
        }
        let mut ifr: libc::ifreq = std::mem::zeroed();
        for (i, b) in name.bytes().enumerate() {
            ifr.ifr_name[i] = b as libc::c_char;
        }
        let rc = libc::ioctl(sock, libc::SIOCGIFADDR as _, &mut ifr);
        libc::close(sock);
        rc == 0
    }
}

#[cfg(not(target_os = "linux"))]
fn check_iface_has_ipv4(_iface: &str) -> bool {
    false
}

/// Kiểm tra nhanh sức khỏe hệ thống (`tailscaled`, `nginx`, mount HDD, IPv4 `eth0`) hoàn toàn bằng
/// `/proc` + `ioctl(SIOCGIFADDR)` trong <0.3ms, KHÔNG fork tiến trình con và KHÔNG đánh thức HDD đang ngủ.
pub fn probe_system_health(hdd_mount: &str, net_iface: &str) -> Result<SystemHealthProbe, String> {
    if !cfg!(target_os = "linux") {
        return Err("linux_only".to_string());
    }
    let mut tailscaled_alive = false;
    let mut nginx_alive = false;
    let proc_dir = fs::read_dir("/proc").map_err(|e| format!("proc_unavailable: {}", e))?;
    for entry_res in proc_dir {
        let Ok(entry) = entry_res else { continue };
        let fname = entry.file_name();
        let Some(pid_str) = fname.to_str() else { continue };
        if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(stat_raw) = fs::read_to_string(format!("/proc/{}/stat", pid_str)) else {
            continue;
        };
        let Some((comm, state, _, _, _)) = parse_proc_stat_line(&stat_raw) else {
            continue;
        };
        if state == 'Z' || state == 'X' {
            continue;
        }
        if comm == "tailscaled" {
            tailscaled_alive = true;
        } else if comm == "nginx" {
            nginx_alive = true;
        }
        if tailscaled_alive && nginx_alive {
            break;
        }
    }

    let mount_path = if hdd_mount.trim().is_empty() {
        "/srv/dev-disk-by-label-data"
    } else {
        hdd_mount.trim()
    };
    let hdd_mounted = fs::symlink_metadata(mount_path).is_ok()
        && check_mountpoint_in_proc_mounts(mount_path);

    let iface = if net_iface.trim().is_empty() {
        "eth0"
    } else {
        net_iface.trim()
    };
    let iface_has_ipv4 = check_iface_has_ipv4(iface);

    Ok(SystemHealthProbe {
        ok: true,
        tailscaled_alive,
        nginx_alive,
        hdd_mounted,
        iface_has_ipv4,
    })
}

/// Liệt kê toàn bộ tiến trình còn sống thuộc `pgid` (trả về `Vec<(pid, ppid)>`, giữ cả direct child có `ppid == api_pid`).
pub fn list_proc_group_members(pgid: i32) -> Result<Vec<(u32, u32)>, String> {
    if !cfg!(target_os = "linux") {
        return Err("linux_only".to_string());
    }
    if pgid <= 1 {
        return Ok(Vec::new());
    }
    let me = std::process::id();
    let proc_dir = fs::read_dir("/proc").map_err(|e| format!("proc_unavailable: {}", e))?;
    let mut out = Vec::new();
    for entry_res in proc_dir {
        let Ok(entry) = entry_res else { continue };
        let fname = entry.file_name();
        let Some(pid_str) = fname.to_str() else { continue };
        if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid_int) = pid_str.parse::<u32>() else { continue };
        if pid_int == me {
            continue;
        }
        let Ok(raw) = fs::read_to_string(format!("/proc/{}/stat", pid_int)) else {
            continue;
        };
        let Some(rparen) = raw.rfind(')') else { continue };
        let Some(after) = raw.get(rparen + 2..) else { continue };
        let mut fields = after.split_whitespace();
        let _state = fields.next();
        let Some(ppid_s) = fields.next() else { continue };
        let Some(pgrp_s) = fields.next() else { continue };
        let (Ok(ppid), Ok(pgrp)) = (ppid_s.parse::<u32>(), pgrp_s.parse::<i32>()) else {
            continue;
        };
        if pgrp == pgid {
            out.push((pid_int, ppid));
        }
    }
    Ok(out)
}

fn read_pwm_state() -> (Option<i64>, Option<i64>, Option<i32>) {
    let base = "/sys/class/pwm/pwmchip0/pwm0";
    if !Path::new(&format!("{}/duty_cycle", base)).exists() {
        return (None, None, None);
    }
    let duty = read_trimmed(&format!("{}/duty_cycle", base)).and_then(|s| s.parse::<i64>().ok());
    let period = read_trimmed(&format!("{}/period", base)).and_then(|s| s.parse::<i64>().ok());
    let enable = read_trimmed(&format!("{}/enable", base)).and_then(|s| s.parse::<i32>().ok());
    (duty, period, enable)
}

fn read_net_totals() -> (u64, u64) {
    let Ok(content) = fs::read_to_string("/proc/net/dev") else {
        return (0, 0);
    };
    let mut rx_total: u64 = 0;
    let mut tx_total: u64 = 0;
    for line in content.lines().skip(2) {
        let Some((iface, stats)) = line.split_once(':') else {
            continue;
        };
        let iface = iface.trim();
        if iface == "lo" {
            continue;
        }
        let cols: Vec<&str> = stats.split_whitespace().collect();
        if cols.len() >= 9 {
            rx_total = rx_total.saturating_add(cols[0].parse::<u64>().unwrap_or(0));
            tx_total = tx_total.saturating_add(cols[8].parse::<u64>().unwrap_or(0));
        }
    }
    (rx_total, tx_total)
}

fn normalize_block_dev_name(target_block_dev: &str) -> String {
    let trimmed = target_block_dev.trim();
    let base = Path::new(if trimmed.is_empty() { "/dev/sda" } else { trimmed })
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("sda");
    if base.starts_with("nvme") || base.starts_with("mmcblk") {
        if let Some(idx) = base.rfind('p') {
            if base[idx + 1..].chars().all(|c| c.is_ascii_digit()) && idx > 0 {
                return base[..idx].to_string();
            }
        }
        base.to_string()
    } else {
        let stripped = base.trim_end_matches(|c: char| c.is_ascii_digit());
        if stripped.is_empty() {
            base.to_string()
        } else {
            stripped.to_string()
        }
    }
}

/// Đọc `/sys/class/block/<dev>/stat` hoàn toàn từ kernel RAM (không đánh thức đĩa quay HDD!).
fn sample_block_activity(
    st: &mut MonitorState,
    target_block_dev: &str,
) -> (u64, u64, u64, u64) {
    let dev = normalize_block_dev_name(target_block_dev);
    let stat_path = format!("/sys/class/block/{}/stat", dev);
    let Ok(raw) = fs::read_to_string(&stat_path) else {
        return (0, 0, 0, 0);
    };
    let cols: Vec<u64> = raw
        .split_whitespace()
        .filter_map(|s| s.parse::<u64>().ok())
        .collect();
    if cols.len() < 11 {
        return (0, 0, 0, 0);
    }
    let reads_completed = cols[0];
    let sectors_read = cols[2];
    let writes_completed = cols[4];
    let sectors_written = cols[6];
    let ios_in_progress = cols[8];
    let total_sectors = sectors_read.wrapping_add(sectors_written);
    let now = Instant::now();

    let idle_secs = match st.block_sectors.get_mut(&dev) {
        Some((prev_sectors, last_active_at)) => {
            if *prev_sectors != total_sectors || ios_in_progress > 0 {
                *prev_sectors = total_sectors;
                *last_active_at = now;
                0
            } else {
                now.duration_since(*last_active_at).as_secs()
            }
        }
        None => {
            st.block_sectors.insert(dev, (total_sectors, now));
            0
        }
    };
    (idle_secs, reads_completed, writes_completed, ios_in_progress)
}

/// Trả về số giây ổ cứng vật lý không phát sinh bất kỳ sector I/O nào (0 syscall chạm đĩa).
pub fn query_hdd_idle_seconds(target_block_dev: &str) -> u64 {
    if !cfg!(target_os = "linux") {
        return 0;
    }
    let Ok(mut guard) = MONITOR_STATE.lock() else {
        return 0;
    };
    let st = guard.get_or_insert_with(MonitorState::new);
    let (idle_secs, _, _, _) = sample_block_activity(st, target_block_dev);
    idle_secs
}

fn is_excluded_proc_name(name_lower: &str) -> bool {
    for pat in DEFAULT_EXCLUDED_SYSTEM_PROCS {
        if name_lower == *pat || name_lower.starts_with(pat) {
            return true;
        }
    }
    false
}

fn parse_proc_stat_line(content: &str) -> Option<(String, char, u64, u64, u64)> {
    let open = content.find('(')?;
    let close = content.rfind(')')?;
    if close <= open {
        return None;
    }
    let comm = content[open + 1..close].to_string();
    let after = content.get(close + 2..)?;
    let fields: Vec<&str> = after.split_whitespace().collect();
    // fields[0]=state, fields[11]=utime (14), fields[12]=stime (15), fields[19]=starttime (22), fields[21]=rss (24)
    if fields.len() < 22 {
        return None;
    }
    let state = fields[0].chars().next().unwrap_or('?');
    let utime = fields[11].parse::<u64>().unwrap_or(0);
    let stime = fields[12].parse::<u64>().unwrap_or(0);
    let starttime = fields[19].parse::<u64>().unwrap_or(0);
    let rss_pages = fields[21].parse::<i64>().unwrap_or(0).max(0) as u64;
    Some((comm, state, utime.saturating_add(stime), starttime, rss_pages))
}

fn sample_top_processes(
    st: &mut MonitorState,
    top_n: usize,
    total_cpu_jiffies: u64,
    sys_cpu_pct: f64,
    mem_total_bytes: u64,
    sys_mem_pct: f64,
) -> Vec<TopProcessEntry> {
    let Ok(proc_dir) = fs::read_dir("/proc") else {
        return Vec::new();
    };
    let dt_jiffies = total_cpu_jiffies.saturating_sub(st.prev_proc_total_ticks);
    let has_prev = st.prev_proc_total_ticks > 0 && dt_jiffies > 0;
    let mut next_pid_ticks: HashMap<u32, u64> = HashMap::with_capacity(128);
    let mut grouped: HashMap<String, (f64, f64)> = HashMap::new();
    let page_size: u64 = 4096;

    for entry_res in proc_dir {
        let Ok(entry) = entry_res else { continue };
        let fname = entry.file_name();
        let Some(pid_str) = fname.to_str() else { continue };
        if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = pid_str.parse::<u32>() else { continue };
        let stat_path = format!("/proc/{}/stat", pid);
        let Ok(stat_raw) = fs::read_to_string(&stat_path) else {
            continue;
        };
        let Some((comm, _state, ticks, _starttime, rss_pages)) = parse_proc_stat_line(&stat_raw) else {
            continue;
        };
        next_pid_ticks.insert(pid, ticks);
        if rss_pages == 0 {
            continue; // kernel thread
        }
        let lower = comm.to_lowercase();
        if is_excluded_proc_name(&lower) {
            continue;
        }
        let cpu_pct = if has_prev {
            let prev_t = st.prev_pid_ticks.get(&pid).copied().unwrap_or(ticks);
            let dp = ticks.saturating_sub(prev_t);
            ((dp as f64 / dt_jiffies as f64) * 100.0).clamp(0.0, 100.0)
        } else {
            0.0
        };
        let mem_pct = if mem_total_bytes > 0 {
            (((rss_pages * page_size) as f64 / mem_total_bytes as f64) * 100.0).clamp(0.0, 100.0)
        } else {
            0.0
        };
        let resource_pct = round1(cpu_pct.max(mem_pct));
        let mem_r = round1(mem_pct);
        let slot = grouped.entry(comm).or_insert((0.0, 0.0));
        slot.0 = round1((slot.0 + resource_pct).min(100.0));
        slot.1 = round1((slot.1 + mem_r).min(100.0));
    }

    st.prev_proc_total_ticks = total_cpu_jiffies;
    st.prev_pid_ticks = next_pid_ticks;

    let user_cpu_sum: f64 = grouped.values().map(|v| v.0).sum();
    let user_mem_sum: f64 = grouped.values().map(|v| v.1).sum();
    let os_cpu = round1((sys_cpu_pct - user_cpu_sum).max(0.0));
    let os_mem = round1((sys_mem_pct - user_mem_sum).max(0.0));

    let mut items: Vec<TopProcessEntry> = grouped
        .into_iter()
        .map(|(name, (cpu, mem))| TopProcessEntry {
            name,
            cpu,
            mem,
            is_system: None,
        })
        .collect();
    items.push(TopProcessEntry {
        name: "Hệ thống (System OS)".to_string(),
        cpu: os_cpu,
        mem: os_mem,
        is_system: Some(true),
    });
    items.sort_by(|a, b| b.cpu.partial_cmp(&a.cpu).unwrap_or(std::cmp::Ordering::Equal));
    items.truncate(top_n.max(1));
    items
}

pub fn collect_sys_snapshot(
    include_top_procs: bool,
    top_n: usize,
    target_block_dev: &str,
) -> Result<SysSnapshot, String> {
    if !cfg!(target_os = "linux") {
        return Err("linux_only".to_string());
    }
    let mut guard = MONITOR_STATE
        .lock()
        .map_err(|_| "monitor_lock_poisoned".to_string())?;
    let st = guard.get_or_insert_with(MonitorState::new);

    let (mut cur_total, mut cur_idle) = read_cpu_jiffies().ok_or_else(|| "proc_stat_unavailable".to_string())?;
    if !st.has_cpu {
        st.prev_cpu_total = cur_total;
        st.prev_cpu_idle = cur_idle;
        st.has_cpu = true;
        std::thread::sleep(Duration::from_millis(20));
        if let Some((t2, i2)) = read_cpu_jiffies() {
            cur_total = t2;
            cur_idle = i2;
        }
    }
    let dt_total = cur_total.saturating_sub(st.prev_cpu_total);
    let dt_idle = cur_idle.saturating_sub(st.prev_cpu_idle);
    let cpu_percent = if dt_total > 0 {
        round1(((dt_total.saturating_sub(dt_idle) as f64) / (dt_total as f64) * 100.0).clamp(0.0, 100.0))
    } else {
        0.0
    };
    st.prev_cpu_total = cur_total;
    st.prev_cpu_idle = cur_idle;

    let (mem_total_bytes, mem_available_bytes) = read_meminfo_bytes();
    let mem_used_bytes = mem_total_bytes.saturating_sub(mem_available_bytes);
    let mem_percent = if mem_total_bytes > 0 {
        round1((mem_used_bytes as f64 / mem_total_bytes as f64) * 100.0)
    } else {
        0.0
    };

    let (uptime_seconds, load_1m) = read_uptime_and_load();
    let cpu_temp_c = read_cpu_temp_c();
    let (pwm_duty, pwm_period, pwm_enable) = read_pwm_state();

    let (rx_now, tx_now) = read_net_totals();
    let now_inst = Instant::now();
    let (net_rx_bps, net_tx_bps) = if let Some(prev_at) = st.prev_net_at {
        let dt = now_inst.duration_since(prev_at).as_secs_f64();
        if dt > 0.05 && rx_now >= st.prev_net_rx && tx_now >= st.prev_net_tx {
            (
                (rx_now - st.prev_net_rx) as f64 / dt,
                (tx_now - st.prev_net_tx) as f64 / dt,
            )
        } else {
            (0.0, 0.0)
        }
    } else {
        (0.0, 0.0)
    };
    st.prev_net_rx = rx_now;
    st.prev_net_tx = tx_now;
    st.prev_net_at = Some(now_inst);

    let (hdd_idle_seconds, hdd_reads_completed, hdd_writes_completed, hdd_ios_in_progress) =
        sample_block_activity(st, target_block_dev);

    let top_processes = if include_top_procs {
        sample_top_processes(
            st,
            top_n,
            cur_total,
            cpu_percent,
            mem_total_bytes,
            mem_percent,
        )
    } else {
        Vec::new()
    };

    Ok(SysSnapshot {
        ok: true,
        cpu_percent,
        mem_total_bytes,
        mem_available_bytes,
        mem_used_bytes,
        mem_percent,
        uptime_seconds,
        load_1m,
        cpu_temp_c,
        net_rx_bps,
        net_tx_bps,
        pwm_duty,
        pwm_period,
        pwm_enable,
        hdd_idle_seconds,
        hdd_reads_completed,
        hdd_writes_completed,
        hdd_ios_in_progress,
        top_processes,
    })
}

/// Dọn tiến trình treo mồ côi & rác `/tmp` bằng Rust thuần, KHÔNG `drop_caches` phá VFS/SQLite cache.
pub fn reclaim_resources(tmp_dir: &str, emergency_drop_caches_mb: u64) -> ReclaimReport {
    let mut killed_pids = Vec::new();
    let mut removed_tmp_files: usize = 0;
    let mut dropped_caches = false;

    let (_mem_total, mem_available_bytes) = if cfg!(target_os = "linux") {
        read_meminfo_bytes()
    } else {
        (0, 0)
    };

    #[cfg(target_os = "linux")]
    {
        if emergency_drop_caches_mb > 0
            && mem_available_bytes > 0
            && mem_available_bytes < emergency_drop_caches_mb * 1024 * 1024
        {
            if fs::write("/proc/sys/vm/drop_caches", b"1\n").is_ok() {
                dropped_caches = true;
            }
        }

        let (uptime_secs, _) = read_uptime_and_load();
        let clk_tck = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as u64;
        let self_pid = std::process::id();

        if let Ok(proc_dir) = fs::read_dir("/proc") {
            for entry_res in proc_dir {
                let Ok(entry) = entry_res else { continue };
                let fname = entry.file_name();
                let Some(pid_str) = fname.to_str() else { continue };
                if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
                    continue;
                }
                let Ok(pid) = pid_str.parse::<u32>() else { continue };
                if pid <= 100 || pid == self_pid {
                    continue;
                }
                let Ok(stat_raw) = fs::read_to_string(format!("/proc/{}/stat", pid)) else {
                    continue;
                };
                let Some((comm, state, _ticks, starttime, _rss)) = parse_proc_stat_line(&stat_raw) else {
                    continue;
                };
                if state == 'Z' || state == 'X' {
                    continue;
                }
                let cmdline = fs::read(format!("/proc/{}/cmdline", pid))
                    .map(|b| {
                        b.into_iter()
                            .map(|c| if c == 0 { b' ' } else { c })
                            .collect::<Vec<u8>>()
                    })
                    .ok()
                    .and_then(|b| String::from_utf8(b).ok())
                    .unwrap_or_default()
                    .to_lowercase();
                let name = comm.to_lowercase();

                const PROTECTED: &[&str] = &[
                    "ffmpeg",
                    "yt-dlp",
                    "ytdlp",
                    "aria2c",
                    "rsync",
                    "rclone",
                    "nas_indexer",
                    "nas_hasher",
                ];
                if PROTECTED
                    .iter()
                    .any(|p| name.contains(p) || cmdline.contains(p))
                {
                    continue;
                }

                let start_secs = starttime / clk_tck;
                let age_secs = uptime_secs.saturating_sub(start_secs);

                let should_kill = ((name == "curl" || name == "wget") && age_secs > 600)
                    || (name == "containerd")
                    || (name.contains("python")
                        && (cmdline.contains("/tmp/loop_") || cmdline.contains("-c import"))
                        && age_secs > 1200);

                if should_kill {
                    let rc = unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
                    if rc == 0 {
                        killed_pids.push(pid);
                    }
                }
            }
        }
    }

    let tmp_root = if tmp_dir.trim().is_empty() {
        Path::new("/tmp")
    } else {
        Path::new(tmp_dir)
    };
    if tmp_root.is_dir() {
        if let Ok(entries) = fs::read_dir(tmp_root) {
            for entry_res in entries {
                let Ok(entry) = entry_res else { continue };
                let fname = entry.file_name();
                let Some(f) = fname.to_str() else { continue };
                let matches_tmp = f.starts_with("loop_")
                    || f.starts_with("ffmpeg_")
                    || f.starts_with("thumb_tmp_")
                    || f.starts_with("test_ytdlp_")
                    || f.starts_with("nas_fast_index")
                    || f.ends_with(".mp4")
                    || f.ends_with(".webm")
                    || f.ends_with(".ts");
                if !matches_tmp {
                    continue;
                }
                let Ok(meta) = entry.file_type() else { continue };
                if !meta.is_file() {
                    continue;
                }
                let is_old = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mt| mt.elapsed().ok())
                    .map(|age| age >= Duration::from_secs(1800))
                    .unwrap_or(false);
                if is_old && fs::remove_file(entry.path()).is_ok() {
                    removed_tmp_files += 1;
                }
            }
        }
    }

    ReclaimReport {
        ok: true,
        killed_pids,
        removed_tmp_files,
        dropped_caches,
        mem_available_bytes,
    }
}

/// Bóc tách kết quả `smartctl` có hỗ trợ trạng thái `STANDBY`/`SLEEP` để không spin-up đĩa quay.
pub fn parse_smartctl_output(raw: &str, serial_hints: &[String]) -> SmartParsedInfo {
    let mut info = SmartParsedInfo {
        standby: false,
        serial_matched: false,
        serial: String::new(),
        smart_status: "Unknown".to_string(),
        temp_c: None,
        reallocated_sectors: None,
        pending_sectors: None,
        offline_uncorrectable: None,
        udma_crc_err: None,
        power_on_hours: None,
        command_timeout: None,
    };

    let upper_hints: Vec<String> = serial_hints.iter().map(|s| s.trim().to_uppercase()).collect();
    for line in raw.lines() {
        let trimmed = line.trim();
        let low = trimmed.to_lowercase();
        if low.contains("device is in standby")
            || low.contains("device is in sleep")
            || low.contains("power mode is:    standby")
            || low.contains("power mode was:   standby")
        {
            info.standby = true;
        }
        if let Some(idx) = low.find("serial number:") {
            let serial_val = trimmed[idx + "serial number:".len()..]
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_uppercase();
            if !serial_val.is_empty() {
                info.serial_matched =
                    upper_hints.is_empty() || upper_hints.iter().any(|h| h == &serial_val);
                info.serial = serial_val;
            }
        }
        if low.contains("smart overall-health") || low.contains("smart health status") {
            if low.contains("passed") || low.contains("ok") {
                info.smart_status = "PASSED".to_string();
            } else if low.contains("failed") {
                info.smart_status = "FAILED".to_string();
            }
        }
        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.len() >= 10 {
            if let Ok(attr_id) = parts[0].parse::<u32>() {
                if let Ok(raw_val) = parts[9].parse::<i64>() {
                    match attr_id {
                        5 => info.reallocated_sectors = Some(raw_val),
                        9 => info.power_on_hours = Some(raw_val),
                        188 => info.command_timeout = Some(raw_val),
                        190 | 194 => {
                            if raw_val > 0 && raw_val < 100 && (attr_id == 194 || info.temp_c.is_none()) {
                                info.temp_c = Some(raw_val as i32);
                            }
                        }
                        197 => info.pending_sectors = Some(raw_val),
                        198 => info.offline_uncorrectable = Some(raw_val),
                        199 => info.udma_crc_err = Some(raw_val),
                        _ => {}
                    }
                }
            }
        }
    }
    info
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_smartctl_active_and_standby() {
        let active = "Serial Number:    X6N7KALWFVLC\nSMART overall-health self-assessment test result: PASSED\n194 Temperature_Celsius     0x0022   100   100   000    Old_age   Always       -       38 (Min/Max 26/48)\n  5 Reallocated_Sector_Ct   0x0033   100   100   010    Pre-fail  Always       -       0\n";
        let parsed = parse_smartctl_output(active, &["X6N7KALWFVLC".to_string()]);
        assert!(!parsed.standby);
        assert!(parsed.serial_matched);
        assert_eq!(parsed.smart_status, "PASSED");
        assert_eq!(parsed.temp_c, Some(38));
        assert_eq!(parsed.reallocated_sectors, Some(0));

        let standby = "Device is in STANDBY mode, exit(2)\n";
        let parsed_sb = parse_smartctl_output(standby, &["X6N7KALWFVLC".to_string()]);
        assert!(parsed_sb.standby);
        assert_eq!(parsed_sb.temp_c, None);
    }

    #[test]
    fn test_normalize_block_dev_name() {
        assert_eq!(normalize_block_dev_name("/dev/sda1"), "sda");
        assert_eq!(normalize_block_dev_name("/dev/sda"), "sda");
        assert_eq!(normalize_block_dev_name("/dev/mmcblk1p2"), "mmcblk1");
        assert_eq!(normalize_block_dev_name("/dev/nvme0n1p1"), "nvme0n1");
    }
}
