use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::File;
use std::io::Read;
use std::path::Path;

#[derive(Debug, Serialize, PartialEq)]
pub struct TikTokRoomState {
    pub is_live: bool,
    pub room_id: String,
    pub status: i64,
    pub detail: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TikTokWatchBatchItem {
    pub username: String,
    pub file_path: String,
    pub http_code: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TikTokWatchEvalResult {
    pub username: String,
    pub verdict: String,
    pub is_live: bool,
    pub reason: String,
    pub media_urls: Vec<String>,
}

fn find_case_insensitive(haystack_lower: &[u8], needle_lower: &[u8], from: usize) -> Option<usize> {
    if needle_lower.is_empty() || from + needle_lower.len() > haystack_lower.len() {
        return None;
    }
    let first = needle_lower[0];
    let end = haystack_lower.len() - needle_lower.len();
    let mut i = from;
    while i <= end {
        if haystack_lower[i] == first && &haystack_lower[i..i + needle_lower.len()] == needle_lower {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn extract_script_by_id<'a>(html: &'a str, target_id: &str) -> Option<&'a str> {
    let bytes = html.as_bytes();
    let mut pos = 0usize;
    while pos + 7 < bytes.len() {
        let lt = match html[pos..].find("<script") {
            Some(off) => pos + off,
            None => break,
        };
        let tag_close = match html[lt..].find('>') {
            Some(off) => lt + off,
            None => break,
        };
        let open_tag = &html[lt..=tag_close];
        let id_dq = format!("id=\"{}\"", target_id);
        let id_sq = format!("id='{}'", target_id);
        if open_tag.contains(&id_dq) || open_tag.contains(&id_sq) {
            let body_start = tag_close + 1;
            if let Some(end_off) = html[body_start..].find("</script>") {
                let content = html[body_start..body_start + end_off].trim();
                if content.starts_with('{') && content.ends_with('}') {
                    return Some(content);
                }
            }
        }
        pos = tag_close + 1;
    }
    None
}

/// Exact Rust port of `_tiktok_sigi_object_slice(html)`.
pub fn tiktok_sigi_object_slice(html: &str) -> &str {
    if html.is_empty() {
        return "";
    }
    if let Some(s) = extract_script_by_id(html, "SIGI_STATE") {
        return s;
    }
    if let Some(s) = extract_script_by_id(html, "__UNIVERSAL_DATA_FOR_REHYDRATION__") {
        return s;
    }

    let bytes = html.as_bytes();
    let lowered: Vec<u8> = bytes.iter().map(|b| b.to_ascii_lowercase()).collect();
    let markers: [&[u8]; 3] = [
        b"window.__sigi_state__=",
        b"window.sigi_state=",
        b"sigi_state=",
    ];

    for marker in &markers {
        let mut search_from = 0usize;
        while let Some(idx) = find_case_insensitive(&lowered, marker, search_from) {
            let start = match html[idx..].find('{') {
                Some(off) => idx + off,
                None => break,
            };
            let gap = html[idx + marker.len()..start].trim();
            if !gap.is_empty() && gap != "=" && gap != ":" {
                search_from = start + 1;
                continue;
            }
            let mut depth = 0i32;
            let mut i = start;
            let n = bytes.len();
            while i < n {
                let c = bytes[i];
                if c == b'"' {
                    i += 1;
                    while i < n {
                        if bytes[i] == b'\\' {
                            i += 2;
                            continue;
                        }
                        if bytes[i] == b'"' {
                            i += 1;
                            break;
                        }
                        i += 1;
                    }
                    continue;
                }
                if c == b'\'' {
                    i += 1;
                    while i < n && bytes[i] != b'\'' {
                        i += 1;
                    }
                    i += 1;
                    continue;
                }
                if c == b'{' {
                    depth += 1;
                } else if c == b'}' {
                    depth -= 1;
                    if depth == 0 {
                        return &html[start..=i];
                    }
                }
                i += 1;
            }
            return "";
        }
    }
    ""
}

fn dig_tiktok_room<'a>(state: &'a Value) -> Option<&'a Value> {
    if let Some(cand) = state.get("LiveRoom").and_then(|v| v.as_object()) {
        if let Some(lr) = cand.get("liveRoom") {
            return Some(lr);
        }
        if let Some(lr) = cand
            .get("liveRoomUserInfo")
            .and_then(|u| u.as_object())
            .and_then(|u| u.get("liveRoom"))
        {
            return Some(lr);
        }
        if (cand.contains_key("roomId") || cand.contains_key("id"))
            && (cand.contains_key("liveRoomStatus") || cand.contains_key("status"))
        {
            return state.get("LiveRoom");
        }
    }
    if let Some(obj) = state.as_object() {
        if obj.contains_key("roomId") || obj.contains_key("liveRoomStatus") || obj.contains_key("status") {
            return Some(state);
        }
    }
    None
}

fn val_to_string_id(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn val_to_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn eval_tiktok_status(status: i64, rid: String) -> TikTokRoomState {
    match status {
        1 | 2 => TikTokRoomState {
            is_live: true,
            room_id: rid,
            status,
            detail: String::new(),
        },
        3 => TikTokRoomState {
            is_live: false,
            room_id: rid,
            status,
            detail: "replay".to_string(),
        },
        4 => TikTokRoomState {
            is_live: false,
            room_id: rid,
            status,
            detail: "offline".to_string(),
        },
        _ => TikTokRoomState {
            is_live: false,
            room_id: rid,
            status,
            detail: format!("unknown status {}", status),
        },
    }
}

fn eval_tiktok_room(room: &Value) -> TikTokRoomState {
    let status = room
        .get("liveRoomStatus")
        .or_else(|| room.get("status"))
        .and_then(val_to_i64)
        .unwrap_or(-1);
    let mut rid = room
        .get("roomId")
        .or_else(|| room.get("id"))
        .map(val_to_string_id)
        .unwrap_or_default();
    if rid.is_empty() {
        if let Some(sd_str) = room
            .get("streamData")
            .and_then(|s| s.get("pull_data"))
            .and_then(|p| p.get("stream_data"))
            .and_then(|v| v.as_str())
        {
            if let Ok(sd_obj) = serde_json::from_str::<Value>(sd_str) {
                if let Some(common_rid) = sd_obj.get("common").and_then(|c| c.get("room_id")) {
                    rid = val_to_string_id(common_rid);
                }
            }
        }
    }
    eval_tiktok_status(status, rid)
}

/// Exact Rust port of `_parse_tiktok_live_room_state(html)`.
pub fn parse_tiktok_live_room_state(html: &str) -> TikTokRoomState {
    if html.is_empty() {
        return TikTokRoomState {
            is_live: false,
            room_id: String::new(),
            status: -1,
            detail: "empty html".to_string(),
        };
    }
    let slice = tiktok_sigi_object_slice(html);
    if !slice.is_empty() {
        if let Ok(state) = serde_json::from_str::<Value>(slice) {
            if let Some(room) = dig_tiktok_room(&state) {
                if room.is_object() {
                    return eval_tiktok_room(room);
                } else if room.is_null() {
                    return eval_tiktok_status(-1, String::new());
                }
            }
            if let Some(lr) = state.get("LiveRoom") {
                if lr.is_object() && lr.get("liveRoomStatus").is_some() {
                    return eval_tiktok_room(lr);
                }
            }
        }
    }
    TikTokRoomState {
        is_live: false,
        room_id: String::new(),
        status: -1,
        detail: "no embedded live room state".to_string(),
    }
}

fn url_rank(u: &str) -> u8 {
    if u.contains("_hd.flv") {
        0
    } else if u.contains("_ld.flv") {
        1
    } else if u.contains(".m3u8") {
        2
    } else if u.contains("_sd.flv") {
        3
    } else {
        9
    }
}

fn push_unique_valid_url(urls: &mut Vec<String>, raw: &str) {
    let cleaned = raw.replace("\\u0026", "&").replace("\\/", "/");
    if (cleaned.contains(".flv") || cleaned.contains(".m3u8"))
        && !cleaned.contains("only_audio=1")
        && !urls.contains(&cleaned)
    {
        urls.push(cleaned);
    }
}

fn walk_lr_node(node: &Value, urls: &mut Vec<String>) {
    const SKIP_KEYS: [&str; 9] = [
        "liveRoomList",
        "recommend",
        "recommendation",
        "recommendations",
        "recommendLive",
        "relatedLive",
        "otherRooms",
        "relatedRooms",
        "extra",
    ];
    match node {
        Value::Object(map) => {
            for (k, v) in map {
                if SKIP_KEYS.contains(&k.as_str()) {
                    continue;
                }
                if let Some(s) = v.as_str() {
                    if s.starts_with("https://") {
                        push_unique_valid_url(urls, s);
                    }
                } else if v.is_object() || v.is_array() {
                    walk_lr_node(v, urls);
                }
            }
        }
        Value::Array(arr) => {
            for item in arr {
                walk_lr_node(item, urls);
            }
        }
        _ => {}
    }
}

fn balanced_around<'a>(pos: usize, text: &'a str) -> &'a str {
    let bytes = text.as_bytes();
    let n = bytes.len();
    if pos > n || n == 0 {
        return "";
    }
    let mut depth = 0i32;
    let mut open: Option<usize> = None;
    let mut j = pos.min(n - 1) as isize;
    while j >= 0 {
        let c = bytes[j as usize];
        if c == b'"' {
            j -= 1;
            while j >= 0 {
                if bytes[j as usize] == b'\\' {
                    j -= 2;
                    continue;
                }
                if bytes[j as usize] == b'"' {
                    j -= 1;
                    break;
                }
                j -= 1;
            }
            continue;
        }
        if c == b'}' {
            depth += 1;
        } else if c == b'{' {
            if depth == 0 {
                open = Some(j as usize);
                break;
            }
            depth -= 1;
        }
        j -= 1;
    }
    let open_idx = match open {
        Some(o) => o,
        None => return "",
    };

    let mut fdepth = 1i32;
    let mut i = open_idx + 1;
    while i < n {
        let c = bytes[i];
        if c == b'"' {
            i += 1;
            while i < n {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if c == b'{' {
            fdepth += 1;
        } else if c == b'}' {
            fdepth -= 1;
            if fdepth == 0 {
                return &text[open_idx..=i];
            }
        }
        i += 1;
    }
    ""
}

fn direct_values(obj_text: &str) -> String {
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(obj_text) {
        let mut out = String::new();
        for v in map.values() {
            match v {
                Value::String(s) => {
                    if !out.is_empty() {
                        out.push(' ');
                    }
                    out.push_str(s);
                }
                Value::Number(n) => {
                    if !out.is_empty() {
                        out.push(' ');
                    }
                    out.push_str(&n.to_string());
                }
                _ => {}
            }
        }
        return out;
    }
    obj_text.to_string()
}

fn harvest_urls(text: &str, out: &mut Vec<String>) {
    let bytes = text.as_bytes();
    let n = bytes.len();
    let mut pos = 0usize;
    while pos < n && out.len() < 80 {
        let idx = match text[pos..].find("https://") {
            Some(off) => pos + off,
            None => break,
        };
        let mut end = idx;
        while end < n
            && !matches!(
                bytes[end],
                b'"' | b'\'' | b'\\' | b'<' | b'>' | b' ' | b'\n' | b'\r' | b'\t'
            )
        {
            end += 1;
        }
        push_unique_valid_url(out, &text[idx..end]);
        pos = (end + 1).max(idx + 8);
    }
}

/// Exact, zero-GC Rust port of `_extract_tiktok_live_media_urls_scoped(html, room_id)`.
pub fn extract_tiktok_live_media_urls_scoped(html: &str, room_id: &str, html_cap: usize) -> Vec<String> {
    if html.is_empty() {
        return Vec::new();
    }

    // 1. Authoritative extraction from `LiveRoom` inside `SIGI_STATE`
    let sigi_json = tiktok_sigi_object_slice(html);
    if !sigi_json.is_empty() {
        if let Ok(state) = serde_json::from_str::<Value>(sigi_json) {
            if let Some(lr) = dig_tiktok_room(&state) {
                if lr.is_object() {
                    let lr_st = lr
                        .get("liveRoomStatus")
                        .or_else(|| lr.get("status"))
                        .and_then(val_to_i64)
                        .unwrap_or(-1);
                    if lr_st == 3 || lr_st == 4 {
                        return Vec::new();
                    }
                    let mut target_rid = lr
                        .get("roomId")
                        .or_else(|| lr.get("id"))
                        .map(val_to_string_id)
                        .unwrap_or_default();
                    let mut urls_found: Vec<String> = Vec::new();

                    if let Some(inner_sd) = lr
                        .get("streamData")
                        .and_then(|s| s.get("pull_data"))
                        .and_then(|p| p.get("stream_data"))
                        .and_then(|v| v.as_str())
                    {
                        if let Ok(sd_obj) = serde_json::from_str::<Value>(inner_sd) {
                            let sd_rid = sd_obj
                                .get("common")
                                .and_then(|c| c.get("room_id"))
                                .map(val_to_string_id)
                                .unwrap_or_default();
                            if target_rid.is_empty() {
                                target_rid = sd_rid.clone();
                            }
                            if room_id.is_empty() || room_id == target_rid || room_id == sd_rid {
                                if let Some(d) = sd_obj.get("data").and_then(|v| v.as_object()) {
                                    for qual in &["hd", "sd", "ld", "origin"] {
                                        if let Some(flv) = d
                                            .get(*qual)
                                            .and_then(|q| q.get("main"))
                                            .and_then(|m| m.get("flv"))
                                            .and_then(|v| v.as_str())
                                        {
                                            push_unique_valid_url(&mut urls_found, flv);
                                        }
                                    }
                                    for qv in d.values() {
                                        if let Some(main_obj) = qv.get("main") {
                                            if let Some(flv) = main_obj.get("flv").and_then(|v| v.as_str()) {
                                                push_unique_valid_url(&mut urls_found, flv);
                                            }
                                            if let Some(hls) = main_obj.get("hls").and_then(|v| v.as_str()) {
                                                if !urls_found.contains(&hls.to_string()) {
                                                    urls_found.push(hls.to_string());
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if urls_found.is_empty() && (room_id.is_empty() || room_id == target_rid) {
                        walk_lr_node(lr, &mut urls_found);
                    }
                    if !urls_found.is_empty() {
                        urls_found.sort_by_key(|u| url_rank(u));
                        return urls_found;
                    }
                }
            }
        }
    }

    if !html.contains(".flv") && !html.contains(".m3u8") {
        return Vec::new();
    }
    if room_id.is_empty() {
        return Vec::new();
    }

    // Cap HTML on a valid UTF-8 char boundary and strip whitespace in a single allocation
    let cap = if html_cap == 0 { 786_432 } else { html_cap }.min(html.len());
    let mut safe_end = cap;
    while safe_end > 0 && !html.is_char_boundary(safe_end) {
        safe_end -= 1;
    }
    let mut full = String::with_capacity(safe_end);
    for ch in html[..safe_end].chars() {
        if !ch.is_whitespace() {
            full.push(ch);
        }
    }

    let needles = [
        format!("\"roomid\":\"{}\"", room_id),
        format!("\"roomid\":{}", room_id),
        format!("\"roomId\":\"{}\"", room_id),
        format!("\"roomId\":{}", room_id),
    ];

    let mut slices: Vec<(usize, &str)> = Vec::new();
    let mut start = 0usize;
    while start < full.len() {
        let mut best_idx: Option<(usize, usize)> = None;
        for needle in &needles {
            if let Some(off) = full[start..].find(needle.as_str()) {
                let pos = start + off;
                // Ensure numeric needle (`"roomId":7001`) is followed by a JSON delimiter, never `"roomId":70019`!
                if !needle.ends_with('"') {
                    let after = pos + needle.len();
                    if after < full.len() && !matches!(full.as_bytes()[after], b',' | b'}' | b']') {
                        continue;
                    }
                }
                if best_idx.map_or(true, |(cur, _)| pos < cur) {
                    best_idx = Some((pos, needle.len()));
                }
            }
        }
        let (idx, matched_len) = match best_idx {
            Some(pair) => pair,
            None => break,
        };
        let obj = balanced_around(idx + matched_len, &full);
        if !obj.is_empty() {
            slices.push((idx, obj));
        }
        start = idx + 1;
        if slices.len() >= 8 {
            break;
        }
    }

    if slices.is_empty() {
        return Vec::new();
    }
    slices.sort_by_key(|(idx, _)| *idx);

    let mut urls = Vec::new();
    for (_, s) in slices {
        let lower_s = s.to_ascii_lowercase();
        if s.contains("\"liveRoomStatus\":4")
            || s.contains("\"liveRoomStatus\":3")
            || lower_s.contains("\"liveroomstatus\":4")
        {
            continue;
        }
        let dv = direct_values(s);
        harvest_urls(&dv, &mut urls);
    }
    if !urls.is_empty() {
        urls.sort_by_key(|u| url_rank(u));
    }
    urls
}

/// Giải mã UTF-8 giống hệt `.decode("utf-8", errors="ignore")` của Python (bỏ qua byte lỗi, không chèn U+FFFD).
fn decode_utf8_ignore(mut input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len());
    loop {
        match std::str::from_utf8(input) {
            Ok(valid) => {
                out.push_str(valid);
                break;
            }
            Err(err) => {
                let (valid, after_valid) = input.split_at(err.valid_up_to());
                // Safety: `valid` is guaranteed valid UTF-8 by `Utf8Error::valid_up_to()`.
                out.push_str(unsafe { std::str::from_utf8_unchecked(valid) });
                match err.error_len() {
                    Some(invalid_len) => input = &after_valid[invalid_len..],
                    None => break,
                }
            }
        }
    }
    out
}

/// Đánh giá toàn diện phản hồi HTML TikTok Live trong Rust (parity 100% với `_parse_tiktok_watch_response`).
pub fn eval_tiktok_watch_html(
    username: &str,
    html: &str,
    http_code: &str,
    html_cap: usize,
) -> TikTokWatchEvalResult {
    let uname = username.to_lowercase();
    let code = http_code.trim();
    if matches!(code, "401" | "403" | "429") {
        return TikTokWatchEvalResult {
            username: uname,
            verdict: "blocked".to_string(),
            is_live: false,
            reason: format!("unknown: TikTok chặn tạm thời HTTP {}", code),
            media_urls: Vec::new(),
        };
    }
    if html.trim().is_empty() {
        return TikTokWatchEvalResult {
            username: uname,
            verdict: "empty".to_string(),
            is_live: false,
            reason: "unknown: TikTok trả trang rỗng hoặc challenge tạm thời".to_string(),
            media_urls: Vec::new(),
        };
    }

    let room = parse_tiktok_live_room_state(html);
    if room.is_live {
        return TikTokWatchEvalResult {
            username: uname,
            verdict: "live".to_string(),
            is_live: true,
            reason: String::new(),
            media_urls: Vec::new(),
        };
    }
    if room.status == 4 {
        return TikTokWatchEvalResult {
            username: uname,
            verdict: "offline".to_string(),
            is_live: false,
            reason: "offline".to_string(),
            media_urls: Vec::new(),
        };
    }

    let mut media_urls = extract_tiktok_live_media_urls_scoped(html, &room.room_id, html_cap);
    if !media_urls.is_empty() {
        media_urls.truncate(2);
        return TikTokWatchEvalResult {
            username: uname,
            verdict: "probe_urls".to_string(),
            is_live: false,
            reason: "unknown: TikTok có URL stream nhưng CDN chưa xác nhận stream còn sống".to_string(),
            media_urls,
        };
    }

    let lowered = html.to_lowercase();
    let live_title = lowered.contains(" is live") && lowered.contains("tiktok");
    let live_room = (lowered.contains("\"room_id\"") || lowered.contains("room_id="))
        && (lowered.contains("\"stream_data\"")
            || lowered.contains("flv")
            || lowered.contains("m3u8"));
    if live_room || live_title {
        return TikTokWatchEvalResult {
            username: uname,
            verdict: "room_no_stream".to_string(),
            is_live: false,
            reason: "unknown: TikTok báo có phòng live nhưng chưa thấy URL stream sống".to_string(),
            media_urls: Vec::new(),
        };
    }

    const CHALLENGE_SIGNALS: [&str; 6] = [
        "captcha",
        "verify to continue",
        "security check",
        "challenge",
        "secsdk-captcha",
        "verifycenter",
    ];
    for sig in &CHALLENGE_SIGNALS {
        if lowered.contains(sig) {
            return TikTokWatchEvalResult {
                username: uname,
                verdict: "challenge".to_string(),
                is_live: false,
                reason: "unknown: TikTok yêu cầu xác minh/captcha tạm thời".to_string(),
                media_urls: Vec::new(),
            };
        }
    }

    const OFFLINE_SIGNALS: [&str; 8] = [
        "live has ended",
        "this live has ended",
        "phòng trực tiếp đã kết thúc",
        "user does not exist",
        "page not available",
        "couldn't find this account",
        "\"liveroomstatus\":4",
        "\"liveroom\":null",
    ];
    for sig in &OFFLINE_SIGNALS {
        if lowered.contains(sig) {
            return TikTokWatchEvalResult {
                username: uname,
                verdict: "offline".to_string(),
                is_live: false,
                reason: "offline".to_string(),
                media_urls: Vec::new(),
            };
        }
    }

    TikTokWatchEvalResult {
        username: uname,
        verdict: "unknown".to_string(),
        is_live: false,
        reason: "unknown: chưa thấy URL stream, chưa xác nhận user đã dừng live".to_string(),
        media_urls: Vec::new(),
    }
}

/// Đọc trực tiếp lô file HTML tạm do `curl` tải về trong Rust (kèm `POSIX_FADV_DONTNEED`),
/// loại bỏ hoàn toàn việc cấp phát chuỗi HTML hàng chục MB trên heap Python mỗi chu kỳ watchdog.
pub fn eval_tiktok_watch_batch(
    items: &[TikTokWatchBatchItem],
    html_cap: usize,
) -> Vec<TikTokWatchEvalResult> {
    let cap = if html_cap == 0 { 786_432 } else { html_cap }.min(8 * 1024 * 1024);
    let mut raw_buf: Vec<u8> = Vec::new();
    let mut out = Vec::with_capacity(items.len());

    for item in items {
        let code = item.http_code.trim();
        let html_str = if code != "000" && !item.file_path.is_empty() {
            match File::open(Path::new(&item.file_path)) {
                Ok(f) => {
                    raw_buf.clear();
                    let _ = (&f).take(cap as u64).read_to_end(&mut raw_buf);
                    let mut advised = 0u64;
                    crate::duplicates::advise_consumed(&f, raw_buf.len() as u64, &mut advised);
                    decode_utf8_ignore(&raw_buf)
                }
                Err(_) => String::new(),
            }
        } else {
            String::new()
        };
        out.push(eval_tiktok_watch_html(&item.username, &html_str, code, cap));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(room: Value, extra: Value) -> String {
        format!(
            "<script>window.SIGI_STATE={};</script>",
            serde_json::json!({ "LiveRoom": { "liveRoom": room }, "extra": extra })
        )
    }

    #[test]
    fn test_tiktok_room_media_regressions_parity() {
        // 1. Preceding closed recommendation is not target object
        let h1 = r#"{"LiveRoom":{"recommendation":{"url":"https://cdn/other.flv"},"roomId":"7001"}}"#;
        assert!(extract_tiktok_live_media_urls_scoped(h1, "7001", 786432).is_empty());

        // 2. Missing room identity never selects recommendation
        let h2 = page(Value::Null, serde_json::json!({"url": "https://cdn/other.flv"}));
        assert!(extract_tiktok_live_media_urls_scoped(&h2, "", 786432).is_empty());

        // 3. Exact room_id not substring of other room
        let h3 = page(
            serde_json::json!({"roomId": "7001", "liveRoomStatus": 1}),
            serde_json::json!({"roomId": "170019", "url": "https://cdn/other.flv"}),
        );
        assert!(extract_tiktok_live_media_urls_scoped(&h3, "7001", 786432).is_empty());

        // 4. Target media preserved and other room excluded
        let h4 = page(
            serde_json::json!({"roomId": "7001", "liveRoomStatus": 1, "url": "https://cdn/target.flv"}),
            serde_json::json!({"roomId": "9999", "url": "https://cdn/other.flv"}),
        );
        assert_eq!(
            extract_tiktok_live_media_urls_scoped(&h4, "7001", 786432),
            vec!["https://cdn/target.flv".to_string()]
        );

        // 5. Null assignment cannot parse next script
        let h5 = r#"window.SIGI_STATE=null;</script><script>{"LiveRoom":{"liveRoomStatus":1,"roomId":"9999"}}</script>"#;
        assert!(!parse_tiktok_live_room_state(h5).is_live);

        // 6. Modern SIGI_STATE script tag with status 2
        let stream_json = serde_json::json!({
            "common": {"room_id": 7691711556303522580_i64},
            "data": {
                "hd": {"main": {"flv": "https://cdn/stream_hd.flv", "hls": "https://cdn/stream_hd.m3u8"}}
            }
        })
        .to_string();
        let payload = serde_json::json!({
            "LiveRoom": {
                "liveRoomUserInfo": {
                    "liveRoom": {
                        "status": 2,
                        "streamData": { "pull_data": { "stream_data": stream_json } }
                    }
                }
            }
        });
        let h6 = format!(
            r#"<html><head><script id="SIGI_STATE" type="application/json">{}</script></head></html>"#,
            payload
        );
        let st = parse_tiktok_live_room_state(&h6);
        assert!(st.is_live);
        assert_eq!(st.room_id, "7691711556303522580");
        assert_eq!(st.status, 2);
        assert_eq!(
            extract_tiktok_live_media_urls_scoped(&h6, &st.room_id, 786432),
            vec![
                "https://cdn/stream_hd.flv".to_string(),
                "https://cdn/stream_hd.m3u8".to_string()
            ]
        );

        // 7. Batch watch evaluator parity
        let tmp = std::env::temp_dir().join(format!("tiktok_batch_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let f_live = tmp.join("live.html");
        let f_off = tmp.join("off.html");
        let f_cap = tmp.join("cap.html");
        std::fs::write(&f_live, &h6).unwrap();
        std::fs::write(&f_off, r#"<html><body>This live has ended</body></html>"#).unwrap();
        std::fs::write(&f_cap, r#"<html><body>Verify to continue secsdk-captcha</body></html>"#).unwrap();

        let evals = eval_tiktok_watch_batch(
            &[
                TikTokWatchBatchItem {
                    username: "Alice".to_string(),
                    file_path: f_live.to_string_lossy().to_string(),
                    http_code: "200".to_string(),
                },
                TikTokWatchBatchItem {
                    username: "Bob".to_string(),
                    file_path: f_off.to_string_lossy().to_string(),
                    http_code: "200".to_string(),
                },
                TikTokWatchBatchItem {
                    username: "Carol".to_string(),
                    file_path: f_cap.to_string_lossy().to_string(),
                    http_code: "200".to_string(),
                },
                TikTokWatchBatchItem {
                    username: "Blocked".to_string(),
                    file_path: String::new(),
                    http_code: "429".to_string(),
                },
            ],
            786_432,
        );
        assert_eq!(evals.len(), 4);
        assert!(evals[0].is_live && evals[0].verdict == "live");
        assert!(!evals[1].is_live && evals[1].reason == "offline");
        assert!(!evals[2].is_live && evals[2].verdict == "challenge");
        assert!(!evals[3].is_live && evals[3].reason.contains("HTTP 429"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
