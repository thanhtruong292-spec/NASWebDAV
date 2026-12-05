use crate::catalogue_worker::resolve_directory;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

pub fn write_manifest(
    db_path: &str,
    root: &Path,
    boundary: &str,
    scope: &str,
    output: &Path,
    snapshot: (i64, i64),
    timeout_ms: u64,
) -> Result<Option<usize>, Box<dyn std::error::Error>> {
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(Duration::from_millis(timeout_ms))?;
    let tx = conn.unchecked_transaction()?;
    let root_text = root.to_str().ok_or("Invalid catalogue root")?;
    let ready: Option<i64> = tx
        .query_row(
            "SELECT 1 FROM index_state WHERE id=1 AND root=?1 AND generation=?2
             AND catalogue_revision=?3 AND ready!=0",
            params![root_text, snapshot.0, snapshot.1],
            |row| row.get(0),
        )
        .optional()?;
    if ready.is_none() {
        return Ok(None);
    }
    let mut stmt = tx.prepare(if scope.is_empty() {
        "SELECT path FROM file_index WHERE is_dir=0 ORDER BY path"
    } else {
        "SELECT path FROM file_index WHERE is_dir=0 AND path>=?1 AND path<?2 ORDER BY path"
    })?;
    let mut rows = if scope.is_empty() {
        stmt.query([])?
    } else {
        // In the binary path collation '0' immediately follows '/'.
        stmt.query(params![format!("{scope}/"), format!("{scope}0")])?
    };
    let mut writer = BufWriter::with_capacity(65536, File::create(output)?);
    let mut previous_parent = None::<String>;
    let mut resolved_parent = PathBuf::new();
    let mut total = 0;
    while let Some(row) = rows.next()? {
        let path = row.get_ref(0)?.as_str()?;
        if path.contains('\\')
            || path.split('/').any(|part| {
                part.is_empty() || part.starts_with('.') || matches!(part, "@eaDir" | "#recycle")
            })
            || !Path::new(path).components().all(|part| matches!(part, Component::Normal(_)))
        {
            return Err("Catalogue NAS chứa đường dẫn không hợp lệ".into());
        }
        let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
        if previous_parent.as_deref() != Some(parent) {
            let physical_parent = if parent.is_empty() {
                root.to_path_buf()
            } else {
                root.join(parent)
            };
            resolved_parent = resolve_directory(&physical_parent, root, boundary)
                .ok_or("Thư mục trong catalogue đã thay đổi")?;
            previous_parent = Some(parent.to_owned());
        }
        serde_json::to_writer(&mut writer, &(path, &resolved_parent))?;
        writer.write_all(b"\n")?;
        total += 1;
    }
    writer.flush()?;
    Ok(Some(total))
}
