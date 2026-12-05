use rusqlite::{params, Connection, OpenFlags};
use std::borrow::Cow;
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::time::Duration;

type CacheRow<'a> = (Cow<'a, str>, i64, i64, Cow<'a, str>, Cow<'a, str>);

fn parse_cache_row(line: &str) -> Option<CacheRow<'_>> {
    let line = line.trim_end_matches(['\r', '\n']);
    if let Some(encoded) = line.strip_prefix('\t') {
        return serde_json::from_str(encoded).ok();
    }
    let mut fields = line.splitn(5, '\t');
    Some((
        fields.next()?.into(),
        fields.next()?.parse().ok()?,
        fields.next()?.parse().ok()?,
        fields.next()?.into(),
        fields.next()?.into(),
    ))
}

pub fn export_cache(
    db_path: &str,
    tsv_path: &str,
    prefix: &str,
    timeout_ms: u64,
) -> Result<usize, Box<dyn std::error::Error>> {
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(Duration::from_millis(timeout_ms))?;
    let mut stmt = conn.prepare(
        "SELECT path, size, mtime, partial, sha256 FROM file_hashes
         WHERE partial != '' OR sha256 != ''",
    )?;
    let mut rows = stmt.query([])?;
    let mut writer = BufWriter::with_capacity(65536, File::create(tsv_path)?);
    let mut count = 0;

    while let Some(row) = rows.next()? {
        let path: &str = row.get_ref(0)?.as_str()?;
        let normalized = path.contains('\\').then(|| path.replace('\\', "/"));
        let relative = normalized.as_deref().unwrap_or(path).trim_start_matches('/');
        let relative = relative.strip_prefix("webdav/").unwrap_or(relative);
        let Some(relative) = relative.strip_prefix(prefix) else {
            continue;
        };
        if relative.is_empty() {
            continue;
        }
        let size: i64 = row.get(1)?;
        let mtime: i64 = row.get(2)?;
        let partial = row.get_ref(3)?.as_str()?;
        let sha = row.get_ref(4)?.as_str()?;
        if relative.contains(['\t', '\r', '\n']) {
            writer.write_all(b"\t")?;
            serde_json::to_writer(&mut writer, &(relative, size, mtime, partial, sha))?;
            writer.write_all(b"\n")?;
        } else {
            writeln!(writer, "{relative}\t{size}\t{mtime}\t{partial}\t{sha}")?;
        }
        count += 1;
    }
    writer.flush()?;
    Ok(count)
}

pub fn import_cache(
    db_path: &str,
    tsv_path: &str,
    prefix: &str,
    scanned_at: i64,
    timeout_ms: u64,
) -> Result<usize, Box<dyn std::error::Error>> {
    let mut reader = BufReader::with_capacity(65536, File::open(tsv_path)?);
    let mut conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(Duration::from_millis(timeout_ms))?;
    let tx = conn.transaction()?;
    let mut count = 0;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO file_hashes(path, size, mtime, sha256, partial, scanned_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(path) DO UPDATE SET
                 size=excluded.size, mtime=excluded.mtime, scanned_at=excluded.scanned_at,
                 sha256=CASE WHEN excluded.sha256='' AND file_hashes.size=excluded.size
                                  AND file_hashes.mtime=excluded.mtime
                                  AND (excluded.partial NOT LIKE 'v2:%'
                                       OR substr(file_hashes.partial,1,instr(file_hashes.partial,'|')) =
                                          substr(excluded.partial,1,instr(excluded.partial,'|')))
                             THEN file_hashes.sha256 ELSE excluded.sha256 END,
                 partial=CASE WHEN excluded.partial='' AND file_hashes.size=excluded.size
                                   AND file_hashes.mtime=excluded.mtime
                              THEN file_hashes.partial ELSE excluded.partial END",
        )?;
        let mut line = Vec::new();
        let mut path = String::new();
        loop {
            line.clear();
            if reader.read_until(b'\n', &mut line)? == 0 || !line.ends_with(b"\n") {
                break;
            }
            let Ok(line) = std::str::from_utf8(&line) else {
                continue;
            };
            let Some((relative, size, mtime, partial, sha)) = parse_cache_row(line) else {
                continue;
            };
            if relative.is_empty() {
                continue;
            }
            path.clear();
            path.push_str(prefix);
            path.push_str(&relative);
            stmt.execute(params![path, size, mtime, sha.as_ref(), partial.as_ref(), scanned_at])?;
            count += 1;
        }
    }
    tx.commit()?;
    Ok(count)
}
