"""Durable, single-lease scheduler state stored in the NAS file catalogue DB."""

import os
import sqlite3
import threading
import time
import uuid


_JOB_TYPES = ("index", "thumbnail", "thumbnail_on_demand", "fingerprint", "duplicates", "hash")
_STATES = ("queued", "running", "paused", "retry", "failed", "complete")
_STATUS_KEYS = (
    "name", "root", "state", "priority", "cursor", "completed", "total",
    "revision", "attempt", "requested_at", "updated_at", "error", "owner", "lease_expires_at"
)

_STATUS_CACHE = {}
_STATUS_CACHE_LOCK = threading.Lock()


def _cache_key(db_path):
    try:
        return os.path.realpath(str(db_path))
    except Exception:
        return str(db_path)


def invalidate_status_cache(db_path=None):
    with _STATUS_CACHE_LOCK:
        if db_path is None:
            _STATUS_CACHE.clear()
        else:
            _STATUS_CACHE.pop(_cache_key(db_path), None)
            _STATUS_CACHE.pop(str(db_path), None)


def _materialize_cached_rows(raw_rows, now_wall, filter_name=None):
    out = []
    for r in raw_rows:
        if filter_name is not None and r[0] != filter_name:
            continue
        exp = float(r[13] or 0.0)
        owner = r[12] if exp > now_wall else ""
        lease_exp = exp if exp > now_wall else 0
        row_vals = (
            r[0], r[1], r[2], r[3], r[4], r[5], r[6],
            r[7], r[8], r[9], r[10], r[11], owner, lease_exp
        )
        out.append(dict(zip(_STATUS_KEYS, row_vals)))
    return out


def _connect(db_path, timeout):
    return sqlite3.connect(db_path, timeout=timeout)


def import_legacy_catalogue(database, legacy):
    """Import the service-owned catalogue once, before accepting requests."""
    if not os.path.isfile(legacy):
        return
    tables = {"file_index", "index_directories", "index_state", "nas_work_jobs",
              "nas_work_lease", "verified_file_hashes", "file_hashes", "file_hash_migrations",
              "thumb_neg_cache", "thumbnail_cache_migrations", "storage_summary_snapshot",
              "storage_summary_revision"}
    conn = sqlite3.connect(database, timeout=30, isolation_level=None)
    try:
        conn.execute("ATTACH DATABASE ? AS old", (legacy,))
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("CREATE TABLE IF NOT EXISTS catalogue_imports (source TEXT PRIMARY KEY)")
            if conn.execute("SELECT 1 FROM catalogue_imports WHERE source='nas_fast_index'").fetchone():
                conn.commit()
                return
            schema = conn.execute("SELECT type,name,tbl_name,sql FROM old.sqlite_master "
                                  "WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' "
                                  "ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END").fetchall()
            if not any(name == "file_index" for _, name, _, _ in schema):
                raise ValueError("Legacy catalogue lacks file_index")
            for kind, name, table, ddl in schema:
                if kind == "trigger" and table == "file_index" and name.startswith("storage_summary_"):
                    continue  # Superseded by one catalogue revision per transaction.
                if table not in tables or kind not in ("table", "index"):
                    raise ValueError("Unknown legacy catalogue object: " + name)
                if kind == "table" and table == "thumb_neg_cache":
                    conn.execute("CREATE TABLE IF NOT EXISTS thumb_neg_cache (path TEXT PRIMARY KEY, ts REAL)")
                    conn.execute("INSERT OR REPLACE INTO main.thumb_neg_cache(path,ts) SELECT path,ts FROM old.thumb_neg_cache")
                    continue
                if kind == "table":
                    ddl_safe = ddl.replace("CREATE TABLE IF NOT EXISTS ", "CREATE TABLE ").replace(
                        "CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
                    conn.execute(ddl_safe)
                    old_cols = [r[1] for r in conn.execute("PRAGMA old.table_info(" + table + ")").fetchall()]
                    col_list = ",".join(old_cols)
                    conn.execute("INSERT OR REPLACE INTO main." + table + "(" + col_list + ") SELECT " + col_list + " FROM old." + table)
                elif kind == "index":
                    ddl_safe = (ddl.replace("CREATE INDEX IF NOT EXISTS ", "CREATE INDEX ")
                                   .replace("CREATE UNIQUE INDEX IF NOT EXISTS ", "CREATE UNIQUE INDEX ")
                                   .replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
                                   .replace("CREATE UNIQUE INDEX ", "CREATE UNIQUE INDEX IF NOT EXISTS ", 1))
                    conn.execute(ddl_safe)
            conn.execute("INSERT OR REPLACE INTO catalogue_imports VALUES ('nas_fast_index')")
            conn.commit()
            invalidate_status_cache(database)
        except Exception:
            if conn.in_transaction:
                conn.rollback()
            raise
    finally:
        conn.close()


def initialize(db_path, timeout=5.0):
    conn = _connect(db_path, timeout)
    try:
        state_table = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='index_state'").fetchone()
        if state_table:
            columns = [row[1] for row in conn.execute("PRAGMA table_info(index_state)")]
            if "catalogue_revision" not in columns:
                conn.execute("ALTER TABLE index_state ADD COLUMN catalogue_revision INTEGER NOT NULL DEFAULT 0")
        conn.execute("""CREATE TABLE IF NOT EXISTS nas_work_jobs (
            name TEXT PRIMARY KEY,
            root TEXT NOT NULL,
            state TEXT NOT NULL,
            priority INTEGER NOT NULL DEFAULT 0,
            cursor TEXT NOT NULL DEFAULT '',
            completed INTEGER NOT NULL DEFAULT 0,
            total INTEGER NOT NULL DEFAULT 0,
            revision INTEGER NOT NULL DEFAULT 0,
            attempt INTEGER NOT NULL DEFAULT 0,
            requested_at REAL NOT NULL,
            updated_at REAL NOT NULL,
            error TEXT NOT NULL DEFAULT ''
        )""")
        conn.execute("""CREATE TABLE IF NOT EXISTS nas_work_lease (
            id INTEGER PRIMARY KEY CHECK (id=1),
            name TEXT NOT NULL,
            owner TEXT NOT NULL,
            token TEXT NOT NULL,
            expires_at REAL NOT NULL,
            updated_at REAL NOT NULL
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS nas_work_jobs_order ON nas_work_jobs(state,priority DESC,requested_at,name)")
        if "catalogue_revision" not in [row[1] for row in conn.execute("PRAGMA table_info(nas_work_lease)")]:
            conn.execute("ALTER TABLE nas_work_lease ADD COLUMN catalogue_revision INTEGER")
        conn.commit()
        invalidate_status_cache(db_path)
    finally:
        conn.close()


def bump_catalogue_revision(conn):
    """Bump once per committed catalogue batch, never once per file row."""
    conn.execute("UPDATE index_state SET catalogue_revision=catalogue_revision+1 WHERE id=1")
    row = conn.execute("SELECT catalogue_revision FROM index_state WHERE id=1").fetchone()
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nas_work_jobs'").fetchone():
        now = time.time()
        # CLIENT-FIRST: thumbnail does not reset from scratch on catalogue bump. It runs on daily idle timer or explicit request.
        conn.execute("""UPDATE nas_work_jobs SET state='queued',cursor='',completed=0,total=0,
                     revision=revision+1,requested_at=?,updated_at=?,error='catalogue_changed'
                     WHERE name IN ('duplicates','fingerprint','hash') AND state='complete'""",
                     (now, now))
        invalidate_status_cache()
    return row[0] if row else 0


def catalogue_revision(conn):
    row = conn.execute("SELECT catalogue_revision FROM index_state WHERE id=1").fetchone()
    return row[0] if row else 0


def _validate_job(name, root):
    if name not in _JOB_TYPES:
        raise ValueError("Unsupported NAS maintenance job")
    if not root or len(root) > 1024 or "\x00" in root:
        raise ValueError("Invalid NAS root")


def request_job(db_path, name, root, priority=0, now=None, timeout=5.0):
    _validate_job(name, root)
    if type(priority) is not int or priority < -100 or priority > 100:
        raise ValueError("Invalid job priority")
    now = time.time() if now is None else float(now)
    conn = _connect(db_path, timeout)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT root,state FROM nas_work_jobs WHERE name=?", (name,)).fetchone()
        if row is None:
            conn.execute("INSERT INTO nas_work_jobs(name,root,state,priority,requested_at,updated_at) VALUES(?,?,'queued',?,?,?)",
                         (name, root, priority, now, now))
        elif row[0] != root:
            lease = conn.execute("SELECT expires_at FROM nas_work_lease WHERE id=1 AND name=?", (name,)).fetchone()
            if lease and lease[0] <= now:
                conn.execute("DELETE FROM nas_work_lease WHERE id=1 AND name=?", (name,))
                lease = None
            if lease:
                raise ValueError("Cannot change root while the job holds the maintenance lease")
            conn.execute("""UPDATE nas_work_jobs SET root=?,state='queued',priority=?,cursor='',
                         completed=0,total=0,revision=revision+1,attempt=0,requested_at=?,updated_at=?,error=''
                         WHERE name=?""", (root, priority, now, now, name))
        elif row[1] in ("complete", "failed"):
            conn.execute("""UPDATE nas_work_jobs SET state='queued',priority=?,cursor='',completed=0,
                         total=0,revision=revision+1,attempt=0,requested_at=?,updated_at=?,error=''
                         WHERE name=?""", (priority, now, now, name))
        else:
            conn.execute("UPDATE nas_work_jobs SET priority=MAX(priority,?),updated_at=? WHERE name=?",
                         (priority, now, name))
        conn.commit()
        invalidate_status_cache(db_path)
        return get_status(db_path, name, now=now, timeout=timeout)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def claim_next(db_path, owner, allowed, lease_seconds=300, now=None, timeout=5.0,
               job_name=None, defer_index=False):
    if not owner or len(owner) > 128:
        raise ValueError("Invalid NAS worker identity")
    if type(lease_seconds) is not int or lease_seconds < 30 or lease_seconds > 3600:
        raise ValueError("Invalid NAS work lease duration")
    if not allowed:
        return None
    if job_name is not None and job_name not in _JOB_TYPES:
        raise ValueError("Unsupported NAS maintenance job")
    now = time.time() if now is None else float(now)
    conn = _connect(db_path, timeout)
    try:
        conn.execute("BEGIN IMMEDIATE")
        lease = conn.execute("SELECT name,expires_at FROM nas_work_lease WHERE id=1").fetchone()
        if lease and lease[1] > now:
            conn.commit()
            return None
        mutated = False
        if lease:
            conn.execute("UPDATE nas_work_jobs SET state=CASE WHEN name='thumbnail_on_demand' THEN 'failed' ELSE 'retry' END,error='lease_expired',updated_at=? WHERE name=? AND state='running'",
                         (now, lease[0]))
            conn.execute("DELETE FROM nas_work_lease WHERE id=1")
            mutated = True
        query = """SELECT name,root,cursor,completed,total,revision,attempt FROM nas_work_jobs
                   WHERE state IN ('queued','paused','retry')"""
        # On-demand work can only run while its HTTP request is present.
        if job_name != "thumbnail_on_demand":
            query += " AND name != 'thumbnail_on_demand'"
        if defer_index and job_name == "thumbnail":
            # FileIndex cannot start while recording. Reuse the existing catalogue
            # for the same root and leave any active lease in control.
            query += """ AND (name != 'index' OR NOT EXISTS (
                SELECT 1 FROM index_state JOIN nas_work_jobs AS thumbnail
                ON thumbnail.name = 'thumbnail' AND thumbnail.root = index_state.root
                WHERE index_state.id = 1 AND (index_state.ready = 1 OR index_state.built = 1)))"""
        query += " ORDER BY priority DESC,requested_at,name LIMIT 1"
        row = conn.execute(query).fetchone()
        if row is not None and job_name is not None and row[0] != job_name:
            conn.commit()
            if mutated:
                invalidate_status_cache(db_path)
            return None
        if row is None:
            conn.commit()
            if mutated:
                invalidate_status_cache(db_path)
            return None
        token = uuid.uuid4().hex
        conn.execute("UPDATE nas_work_jobs SET state='running',attempt=attempt+1,updated_at=?,error='' WHERE name=?",
                     (now, row[0]))
        revision = catalogue_revision(conn)
        conn.execute("INSERT OR REPLACE INTO nas_work_lease(id,name,owner,token,expires_at,updated_at,catalogue_revision) VALUES(1,?,?,?,?,?,?)",
                     (row[0], owner, token, now + lease_seconds, now, revision))
        conn.commit()
        invalidate_status_cache(db_path)
        return {"name": row[0], "root": row[1], "cursor": row[2], "completed": row[3],
                "total": row[4], "revision": row[5], "attempt": row[6] + 1,
                "catalogue_revision": revision,
                "owner": owner, "token": token, "expires_at": now + lease_seconds}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def checkpoint(db_path, name, owner, token, cursor, completed, total, state="running",
               error="", now=None, lease_seconds=300, timeout=5.0):
    if name not in _JOB_TYPES or state not in _STATES:
        raise ValueError("Invalid NAS work state")
    if not owner or not token or not isinstance(cursor, str) or len(cursor) > 2048:
        raise ValueError("Invalid NAS work checkpoint")
    if type(completed) is not int or type(total) is not int or completed < 0 or total < 0 or completed > total:
        raise ValueError("Invalid NAS work progress")
    if state == "complete" and completed != total:
        raise ValueError("Incomplete NAS work cannot be marked complete")
    if type(lease_seconds) is not int or lease_seconds < 30 or lease_seconds > 3600:
        raise ValueError("Invalid NAS work lease duration")
    if len(error) > 256:
        error = error[:256]
    now = time.time() if now is None else float(now)
    conn = _connect(db_path, timeout)
    try:
        conn.execute("BEGIN IMMEDIATE")
        lease = conn.execute("SELECT expires_at,catalogue_revision FROM nas_work_lease WHERE id=1 AND name=? AND owner=? AND token=?",
                             (name, owner, token)).fetchone()
        if lease is None or lease[0] <= now:
            conn.rollback()
            return False
        changed = (state == "complete" and name in ("duplicates", "fingerprint", "hash")
                   and lease[1] != catalogue_revision(conn))
        if changed:
            state, cursor, completed, total, error = "retry", "", 0, 0, "catalogue_changed"
        conn.execute("UPDATE nas_work_jobs SET state=?,cursor=?,completed=?,total=?,updated_at=?,error=? WHERE name=?",
                     (state, cursor, completed, total, now, error, name))
        if state == "running":
            conn.execute("UPDATE nas_work_lease SET expires_at=?,updated_at=? WHERE id=1 AND name=? AND owner=? AND token=?",
                         (now + lease_seconds, now, name, owner, token))
        else:
            conn.execute("DELETE FROM nas_work_lease WHERE id=1 AND name=? AND owner=? AND token=?",
                         (name, owner, token))
        conn.commit()
        invalidate_status_cache(db_path)
        return not changed
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_status(db_path, name=None, now=None, timeout=5.0):
    explicit_now = now is not None
    now_wall = time.time() if now is None else float(now)
    conn = _connect(db_path, timeout)
    try:
        if name is None:
            raw_rows = conn.execute("""SELECT j.name,j.root,j.state,j.priority,j.cursor,j.completed,j.total,
                                      j.revision,j.attempt,j.requested_at,j.updated_at,j.error,
                                      COALESCE(l.owner,''),COALESCE(l.expires_at,0)
                                      FROM nas_work_jobs j LEFT JOIN nas_work_lease l ON l.id=1 AND l.name=j.name
                                      ORDER BY j.priority DESC,j.requested_at,j.name""").fetchall()
            if not explicit_now:
                with _STATUS_CACHE_LOCK:
                    _STATUS_CACHE[_cache_key(db_path)] = {
                        "ts": time.monotonic(),
                        "rows": list(raw_rows),
                    }
            return _materialize_cached_rows(raw_rows, now_wall)
        rows = conn.execute("""SELECT j.name,j.root,j.state,j.priority,j.cursor,j.completed,j.total,
                              j.revision,j.attempt,j.requested_at,j.updated_at,j.error,
                              CASE WHEN l.expires_at>? THEN l.owner ELSE '' END,
                              CASE WHEN l.expires_at>? THEN l.expires_at ELSE 0 END
                              FROM nas_work_jobs j LEFT JOIN nas_work_lease l ON l.id=1 AND l.name=j.name
                              WHERE j.name=?""", (now_wall, now_wall, name)).fetchall()
        return [dict(zip(_STATUS_KEYS, row)) for row in rows]
    finally:
        conn.close()


def get_status_cached(db_path, name=None, ttl=1800.0, active_ttl=15.0, timeout=5.0):
    """RAM-cached job status for 24/7 background daemons; eliminates repetitive idle HDD SQLite queries."""
    now_wall = time.time()
    now_mono = time.monotonic()
    ckey = _cache_key(db_path)
    with _STATUS_CACHE_LOCK:
        entry = _STATUS_CACHE.get(ckey)
        if entry is not None:
            raw_rows = entry["rows"]
            has_active = any(
                r[2] in ("queued", "running", "paused", "retry")
                or (float(r[13] or 0.0) > 0.0 and float(r[13] or 0.0) <= now_wall)
                for r in raw_rows
                if (name is None or r[0] == name)
            )
            eff_ttl = float(active_ttl) if has_active else float(ttl)
            if (now_mono - entry["ts"]) < eff_ttl:
                return _materialize_cached_rows(raw_rows, now_wall, filter_name=name)
    all_rows = get_status(db_path, name=None, timeout=timeout)
    if name is None:
        return all_rows
    return [item for item in all_rows if item.get("name") == name]


def owns_lease(db_path, name, owner, token, now=None, timeout=5.0):
    if name not in _JOB_TYPES or not owner or not token:
        return False
    now = time.time() if now is None else float(now)
    conn = _connect(db_path, timeout)
    try:
        row = conn.execute("SELECT 1 FROM nas_work_lease WHERE id=1 AND name=? AND owner=? AND token=? AND expires_at>?",
                           (name, owner, token, now)).fetchone()
        return row is not None
    finally:
        conn.close()


def recover_local_leases(db_path, owner_prefix="nas:", now=None, timeout=5.0):
    """Release orphaned in-process leases left behind by a previous nas_api PID while preserving checkpoints."""
    if not owner_prefix or not isinstance(owner_prefix, str):
        raise ValueError("Invalid owner prefix")
    now = time.time() if now is None else float(now)
    conn = _connect(db_path, timeout)
    try:
        conn.execute("BEGIN IMMEDIATE")
        lease = conn.execute("SELECT name,owner FROM nas_work_lease WHERE id=1").fetchone()
        if not lease or not str(lease[1] or "").startswith(owner_prefix):
            conn.commit()
            return False
        job_name = lease[0]
        next_state = "failed" if job_name == "thumbnail_on_demand" else "paused"
        conn.execute(
            "UPDATE nas_work_jobs SET state=CASE WHEN state='running' THEN ? ELSE state END,"
            "error=CASE WHEN state='running' THEN 'service_restarted' ELSE error END,updated_at=? WHERE name=?",
            (next_state, now, job_name))
        conn.execute("DELETE FROM nas_work_lease WHERE id=1")
        conn.commit()
        invalidate_status_cache(db_path)
        return True
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
