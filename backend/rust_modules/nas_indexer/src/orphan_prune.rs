use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
    0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
    0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
    0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
    0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
    0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

/// Zero-dependency RFC 1321 MD5 returning raw 16 bytes (saves ~10x RAM vs hex strings in a 400k HashSet).
pub fn md5_bytes(data: &[u8]) -> [u8; 16] {
    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let rem = (data.len() + 1) % 64;
    let pad_zeros = if rem <= 56 { 56 - rem } else { 120 - rem };
    let total_len = data.len() + 1 + pad_zeros + 8;

    let mut msg = Vec::with_capacity(total_len);
    msg.extend_from_slice(data);
    msg.push(0x80);
    msg.resize(data.len() + 1 + pad_zeros, 0u8);
    msg.extend_from_slice(&bit_len.to_le_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, w) in chunk.chunks_exact(4).enumerate() {
            m[i] = u32::from_le_bytes([w[0], w[1], w[2], w[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = if i < 16 {
                ((b & c) | (!b & d), i)
            } else if i < 32 {
                ((d & b) | (!d & c), (5 * i + 1) % 16)
            } else if i < 48 {
                (b ^ c ^ d, (3 * i + 5) % 16)
            } else {
                (c ^ (b | !d), (7 * i) % 16)
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(MD5_K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(MD5_S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

pub fn md5_hex(data: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = md5_bytes(data);
    let mut s = Vec::with_capacity(32);
    for &b in &digest {
        s.push(HEX[(b >> 4) as usize]);
        s.push(HEX[(b & 0x0f) as usize]);
    }
    // Safe: ASCII hex digits only
    unsafe { String::from_utf8_unchecked(s) }
}

fn parse_hex_16(hex_str: &str) -> Option<[u8; 16]> {
    if hex_str.len() != 32 {
        return None;
    }
    let bytes = hex_str.as_bytes();
    let mut out = [0u8; 16];
    for i in 0..16 {
        let hi = match bytes[2 * i] {
            b'0'..=b'9' => bytes[2 * i] - b'0',
            b'a'..=b'f' => bytes[2 * i] - b'a' + 10,
            b'A'..=b'F' => bytes[2 * i] - b'A' + 10,
            _ => return None,
        };
        let lo = match bytes[2 * i + 1] {
            b'0'..=b'9' => bytes[2 * i + 1] - b'0',
            b'a'..=b'f' => bytes[2 * i + 1] - b'a' + 10,
            b'A'..=b'F' => bytes[2 * i + 1] - b'A' + 10,
            _ => return None,
        };
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

fn percent_decode(input: &str) -> String {
    if !input.contains('%') {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = match bytes[i + 1] {
                b'0'..=b'9' => Some(bytes[i + 1] - b'0'),
                b'a'..=b'f' => Some(bytes[i + 1] - b'a' + 10),
                b'A'..=b'F' => Some(bytes[i + 1] - b'A' + 10),
                _ => None,
            };
            let h2 = match bytes[i + 2] {
                b'0'..=b'9' => Some(bytes[i + 2] - b'0'),
                b'a'..=b'f' => Some(bytes[i + 2] - b'a' + 10),
                b'A'..=b'F' => Some(bytes[i + 2] - b'A' + 10),
                _ => None,
            };
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push((a << 4) | b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn clean_safe_relative(raw_path: &str) -> Option<String> {
    if raw_path.is_empty() {
        return None;
    }
    let decoded = percent_decode(raw_path);
    let stripped = if let Some(rest) = decoded.strip_prefix("/webdav/") {
        rest
    } else if decoded == "/webdav" {
        ""
    } else if let Some(rest) = decoded.strip_prefix("/webdav") {
        rest
    } else {
        decoded.as_str()
    };
    let rel = stripped.trim_start_matches('/');
    if rel.is_empty() || rel.contains('\\') || rel.contains('\0') {
        return None;
    }
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(_) => {}
            _ => return None,
        }
    }
    Some(rel.to_string())
}

fn orphan_absence_confirmed(raw: &str, base: &Path, smb_roots: &[PathBuf]) -> bool {
    let relative = match clean_safe_relative(raw) {
        Some(relative) => relative,
        None => return false,
    };
    for root in std::iter::once(base).chain(smb_roots.iter().map(PathBuf::as_path)) {
        match fs::canonicalize(root.join(&relative)) {
            Ok(real) => {
                if !real.starts_with(root) {
                    return false;
                }
                match fs::metadata(real) {
                    Ok(meta) if meta.is_file() => return false,
                    Ok(_) => (),
                    Err(_) => return false,
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return false,
        }
    }
    true
}

#[derive(Debug, Serialize)]
pub struct OrphanHashPlan {
    pub hashes: Vec<(String, i64)>,
    pub verified: Vec<(String, String, String)>,
}

/// Locate candidates in a read-only process. The service owns validation and deletion.
pub fn plan_orphan_hashes(
    db_path: &str, base_dir: &str, smb_roots: &[String],
) -> Result<OrphanHashPlan, String> {
    use rusqlite::OpenFlags;
    let base = fs::canonicalize(base_dir).map_err(|err| err.to_string())?;
    let smb: Vec<PathBuf> = smb_roots.iter().filter_map(|root| fs::canonicalize(root).ok())
        .filter(|root| root.is_dir() && *root != base).collect();
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|err| err.to_string())?;
    conn.busy_timeout(Duration::from_secs(3)).map_err(|err| err.to_string())?;
    conn.execute_batch("BEGIN").map_err(|err| err.to_string())?;
    let mut hashes = Vec::new();
    let mut stmt = conn.prepare("SELECT path,scanned_at FROM file_hashes").map_err(|err| err.to_string())?;
    let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
    while let Some(row) = rows.next().map_err(|err| err.to_string())? {
        let path: String = row.get(0).map_err(|err| err.to_string())?;
        if orphan_absence_confirmed(&path, &base, &smb) {
            hashes.push((path, row.get(1).map_err(|err| err.to_string())?));
            if hashes.len() == 1024 {
                break;
            }
        }
    }
    let mut verified = Vec::new();
    let has_verified: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='verified_file_hashes')",
        [], |row| row.get(0),
    ).map_err(|err| err.to_string())?;
    if has_verified {
        let mut stmt = conn.prepare("SELECT file_id,path,version FROM verified_file_hashes WHERE path != ''")
            .map_err(|err| err.to_string())?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(row) = rows.next().map_err(|err| err.to_string())? {
            let path: String = row.get(1).map_err(|err| err.to_string())?;
            if orphan_absence_confirmed(&path, &base, &smb) {
                verified.push((row.get(0).map_err(|err| err.to_string())?, path,
                               row.get(2).map_err(|err| err.to_string())?));
                if verified.len() == 1024 {
                    break;
                }
            }
        }
    }
    Ok(OrphanHashPlan { hashes, verified })
}

/// Find stale JPEG cache entries against a pinned, matching catalogue. The caller
/// rechecks the revision and file metadata before applying any deletions.
pub fn plan_orphan_thumbnails(
    db_path: &str, base_dir: &str, thumb_dir_name: &str, min_age_secs: u64,
) -> Result<Option<(i64, Vec<String>)>, String> {
    use rusqlite::OpenFlags;
    let base = fs::canonicalize(base_dir).map_err(|err| err.to_string())?;
    if !matches!(thumb_dir_name, ".thumbs" | ".thumbnails") || !base.is_dir() {
        return Ok(None);
    }
    let thumb_dir = base.join(thumb_dir_name);
    let meta = match fs::symlink_metadata(&thumb_dir) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    if !meta.file_type().is_dir() {
        return Ok(None);
    }
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|err| err.to_string())?;
    conn.busy_timeout(Duration::from_secs(3)).map_err(|err| err.to_string())?;
    conn.execute_batch("BEGIN").map_err(|err| err.to_string())?;
    let (root, ready, revision): (String, i64, i64) = conn
        .query_row("SELECT root,ready,catalogue_revision FROM index_state WHERE id=1", [],
                   |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .map_err(|err| err.to_string())?;
    let root_canon = fs::canonicalize(&root).unwrap_or_else(|_| PathBuf::from(&root));
    if ready != 1 || (Path::new(&root) != base && root_canon != base) {
        return Ok(None);
    }
    let has_new_folder = base.to_string_lossy().contains("New folder");
    let mut valid = HashSet::new();
    let mut hash_input = String::new();
    {
        let mut stmt = conn.prepare("SELECT path FROM file_index WHERE is_dir=0")
            .map_err(|err| err.to_string())?;
        let mut rows = stmt.query([]).map_err(|err| err.to_string())?;
        while let Some(row) = rows.next().map_err(|err| err.to_string())? {
            let path: String = row.get(0).map_err(|err| err.to_string())?;
            let relative = path.trim_start_matches('/');
            if relative.is_empty() {
                continue;
            }
            hash_input.clear();
            if has_new_folder {
                hash_input.push_str("New folder/");
            }
            hash_input.push_str(relative);
            valid.insert(md5_bytes(hash_input.as_bytes()));
        }
    }
    if valid.is_empty() {
        return Ok(None);
    }
    let cutoff = SystemTime::now().checked_sub(Duration::from_secs(min_age_secs))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut stale = Vec::new();
    for entry in fs::read_dir(thumb_dir).map_err(|err| err.to_string())? {
        let entry = entry.map_err(|err| err.to_string())?;
        let fname = entry.file_name();
        let name = match fname.to_str() {
            Some(name) => name,
            None => continue,
        };
        let digest = match name.strip_suffix(".jpg").and_then(parse_hex_16) {
            Some(digest) => digest,
            None => continue,
        };
        if !valid.contains(&digest) && entry.file_type().map_err(|err| err.to_string())?.is_file() {
            if entry.metadata().and_then(|md| md.modified()).map(|m| m < cutoff).unwrap_or(false) {
                stale.push(name.to_owned());
                if stale.len() == 1024 {
                    break;
                }
            }
        }
    }
    Ok(Some((revision, stale)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_md5_rfc1321_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"The quick brown fox jumps over the lazy dog"),
            "9e107d9d372bb6826bd81d3542a419d6"
        );
        // 56-byte boundary test (exact multi-block padding edge case)
        assert_eq!(
            md5_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "8215ef0796a20bcaaae116d3876c664a"
        );
    }
}
