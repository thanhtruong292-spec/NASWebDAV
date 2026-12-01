use crate::dir_scanner::IndexedFileEntry;
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct DirectoryUpdate {
    pub generation: i64,
    pub saved_stamp: Option<String>,
    pub stamp: String,
    pub complete: bool,
    pub entries: Vec<IndexedFileEntry>,
    pub children: Vec<String>,
    pub now: f64,
    #[serde(default)]
    pub cached_scan: bool,
    #[serde(default)]
    pub scan_path: String,
}

pub fn reconcile(
    database: &str, root: &str, parent: &str, update: DirectoryUpdate,
) -> rusqlite::Result<bool> {
    let mut conn = Connection::open(database)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM index_directories d JOIN index_state s ON s.id=1
         WHERE d.path=?1 AND d.stamp IS ?2 AND s.root=?3 AND s.generation=?4)",
        params![parent, update.saved_stamp, root, update.generation], |row| row.get(0),
    )?;
    if !current {
        return Ok(false);
    }
    tx.execute_batch("CREATE TEMP TABLE incoming(path TEXT PRIMARY KEY,name TEXT,norm_name TEXT,
                      is_dir INTEGER,size INTEGER,mtime INTEGER,mime TEXT,parent TEXT)")?;
    {
        let mut insert=tx.prepare("INSERT INTO incoming VALUES (?1,?2,?3,?4,?5,?6,?7,?8)")?;
        for (path,name,norm,is_dir,size,mtime,mime,owner) in update.entries {
            insert.execute(params![path,name,norm,is_dir,size,mtime,mime,owner])?;
        }
    }
    let removed_dirs: Vec<String> = {
        let mut query=tx.prepare("SELECT path FROM file_index f WHERE parent=?1 AND is_dir=1
                                   AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.path=f.path)")?;
        let rows=query.query_map(params![parent],|row| row.get(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut changes=0;
    for path in removed_dirs {
        let end=format!("{}0",path.trim_end_matches('/'));
        changes+=tx.execute("DELETE FROM file_index WHERE path>=?1 AND path<?2",params![path,end])?;
        tx.execute("DELETE FROM index_directories WHERE path>=?1 AND path<?2",params![path,end])?;
    }
    changes+=tx.execute("DELETE FROM file_index WHERE parent=?1 AND
                         NOT EXISTS (SELECT 1 FROM incoming i WHERE i.path=file_index.path)",params![parent])?;
    changes+=tx.execute("INSERT OR REPLACE INTO file_index(path,name,norm_name,is_dir,size,mtime,mime,parent)
        SELECT i.path,i.name,i.norm_name,i.is_dir,i.size,i.mtime,i.mime,i.parent FROM incoming i
        WHERE NOT EXISTS(SELECT 1 FROM file_index f WHERE f.path=i.path AND f.name IS i.name
          AND f.norm_name IS i.norm_name AND f.is_dir IS i.is_dir AND f.size IS i.size
          AND f.mtime IS i.mtime AND f.mime IS i.mime AND f.parent IS i.parent)",[])?;
    for child in update.children {
        tx.execute("INSERT OR IGNORE INTO index_directories(path) VALUES (?1)",params![child])?;
    }
    tx.execute("UPDATE index_directories SET stamp=?1,complete=?2 WHERE path=?3",
               params![update.stamp,update.complete,parent])?;
    if changes != 0 {
        tx.execute("UPDATE index_state SET catalogue_revision=catalogue_revision+1 WHERE id=1",[])?;
        let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='nas_work_jobs')",[],|r|r.get(0))?;
        if exists {
            tx.execute("UPDATE nas_work_jobs SET state='queued',cursor='',completed=0,total=0,
                        revision=revision+1,requested_at=?1,updated_at=?1,error='catalogue_changed'
                        WHERE name IN ('duplicates','fingerprint','hash') AND state='complete'",params![update.now])?;
        }
    }
    tx.commit()?;
    Ok(true)
}
