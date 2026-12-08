"""Regression tests for final Python -> Rust bottleneck migrations & Python 3.5.3 invariants."""
import ast
import json
import os
import sqlite3
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from backend import nas_api_server, rust_bridge


REPO_ROOT = Path(__file__).resolve().parents[1]


def test_python35_strict_compliance_in_backend_and_bridge():
    """Verify zero f-strings, walrus, numeric underscores, variable annotations, or os.scandir in backend."""
    for rel in ("backend/nas_api_server.py", "backend/rust_bridge.py"):
        src = (REPO_ROOT / rel).read_text(encoding="utf-8")
        tree = ast.parse(src)
        for node in ast.walk(tree):
            assert not isinstance(node, ast.JoinedStr), f"Forbidden f-string in {rel}:{getattr(node, 'lineno', '?')}"
            assert not isinstance(node, ast.AnnAssign), f"Forbidden variable annotation in {rel}:{getattr(node, 'lineno', '?')}"
            if hasattr(ast, "NamedExpr"):
                assert not isinstance(node, ast.NamedExpr), f"Forbidden walrus := in {rel}:{getattr(node, 'lineno', '?')}"
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                if isinstance(node.func.value, ast.Name) and node.func.value.id == "os" and node.func.attr == "scandir":
                    raise AssertionError(f"Forbidden os.scandir in {rel}:{node.lineno}")


def test_fan_settings_cache_avoids_redundant_json_reads_and_invalidates_on_save(tmp_path, monkeypatch):
    cfg = tmp_path / "fan_custom.json"
    cfg.write_text(json.dumps({"mode": "custom", "on_temp": 44.0, "off_temp": 40.0}), encoding="utf-8")
    monkeypatch.setattr(nas_api_server, "FAN_SETTINGS_FILE", str(cfg))
    with nas_api_server._FAN_SETTINGS_CACHE_LOCK:
        nas_api_server._FAN_SETTINGS_CACHE["sig"] = None
        nas_api_server._FAN_SETTINGS_CACHE["data"] = None

    s1 = nas_api_server._load_fan_settings()
    assert s1["mode"] == "custom" and s1["on_temp"] == 44.0
    # Mutating caller copy must not poison cache
    s1["mode"] = "mutated"
    s2 = nas_api_server._load_fan_settings()
    assert s2["mode"] == "custom"

    nas_api_server._save_fan_settings({"mode": "off", "on_temp": 45.0, "off_temp": 41.0})
    s3 = nas_api_server._load_fan_settings()
    assert s3["mode"] == "off" and s3["on_temp"] == 45.0


def test_prune_orphaned_hashes_prefers_rust_even_during_active_livestream(tmp_path, monkeypatch):
    keep_file = tmp_path / "keep.jpg"
    keep_file.write_bytes(b"KEEP")
    db_path = tmp_path / "idx.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE file_hashes (path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, sha256 TEXT, partial TEXT, scanned_at INTEGER);
        CREATE TABLE verified_file_hashes (file_id TEXT PRIMARY KEY, version TEXT, size INTEGER, sha256 TEXT, verified_at REAL, path TEXT);
        INSERT INTO file_hashes VALUES ('keep.jpg', 4, 1, 'aa', 'ht64:1', 10);
        INSERT INTO file_hashes VALUES ('deleted.jpg', 4, 1, 'bb', 'ht64:2', 11);
        """
    )
    conn.commit()
    conn.close()

    called_rust = []

    def fake_plan_hashes(db_p, root_p, smb_roots):
        called_rust.append((db_p, root_p))
        return {"hashes": [["deleted.jpg", 11]], "verified": []}

    monkeypatch.setattr(nas_api_server, "_get_webdav_public_dir", lambda: str(tmp_path))
    monkeypatch.setattr(nas_api_server, "_resolve_webdav_request_path", lambda p: str(tmp_path / os.path.basename(p)))
    monkeypatch.setattr(nas_api_server, "_hash_db", lambda: sqlite3.connect(str(db_path)))
    monkeypatch.setattr(nas_api_server, "_background_heavy_work_allowed", lambda *a, **kw: False)
    monkeypatch.setattr(nas_api_server, "_active_livestream_state", lambda: (2, False))
    monkeypatch.setattr(nas_api_server.rust_bridge, "plan_orphan_hash_sweep_rust", fake_plan_hashes)
    monkeypatch.setattr(nas_api_server.rust_bridge, "plan_orphan_thumbnail_sweep_rust", lambda *a, **kw: None)

    # During active livestream: must NOT fall back to 400k-row pure-Python sweep
    pruned_busy, _ = nas_api_server._prune_orphaned_hashes_and_thumbs()
    assert len(called_rust) == 1
    assert os.path.abspath(called_rust[0][0]) == os.path.abspath(str(db_path))
    assert pruned_busy == 0

    # Once idle: applies Rust plan and deletes orphan row
    monkeypatch.setattr(nas_api_server, "_background_heavy_work_allowed", lambda *a, **kw: True)
    monkeypatch.setattr(nas_api_server, "_active_livestream_state", lambda: (0, False))
    pruned_idle, _ = nas_api_server._prune_orphaned_hashes_and_thumbs()
    assert pruned_idle == 1


def test_tiktok_watch_batch_uses_rust_and_probes_candidate_urls(monkeypatch):
    def fake_curl(cmd, **kwargs):
        outs = [cmd[i + 1] for i, a in enumerate(cmd) if a == "-o"]
        for out in outs:
            Path(out).write_text("<html>stub</html>", encoding="utf-8")
        return SimpleNamespace(stdout=b"200\n200\n429\n")

    probe_calls = []

    def fake_probe(url, cookies, ua):
        probe_calls.append(url)
        return (url.endswith("_hd.flv"), "")

    def fake_batch_eval(items, cap):
        assert len(items) == 3
        return [
            {"username": "alice", "verdict": "live", "is_live": True, "reason": "", "media_urls": []},
            {
                "username": "bob",
                "verdict": "probe_urls",
                "is_live": False,
                "reason": "unknown: CDN check",
                "media_urls": ["https://cdn.example/bob_sd.flv", "https://cdn.example/bob_hd.flv"],
            },
            {"username": "carol", "verdict": "blocked", "is_live": False, "reason": "unknown: TikTok chặn tạm thời HTTP 429", "media_urls": []},
        ]

    monkeypatch.setattr(subprocess, "run", fake_curl)
    monkeypatch.setattr(nas_api_server, "_tiktok_cookies_path", lambda: "")
    monkeypatch.setattr(nas_api_server, "_tiktok_stream_url_seems_live", fake_probe)
    monkeypatch.setattr(nas_api_server.rust_bridge, "eval_tiktok_watch_batch_rust", fake_batch_eval)

    res = nas_api_server._check_tiktok_users_live(["Alice", "Bob", "Carol"])
    assert res["alice"] == (True, "")
    assert res["bob"] == (True, "")
    assert "429" in res["carol"][1]
    assert probe_calls == ["https://cdn.example/bob_sd.flv", "https://cdn.example/bob_hd.flv"]


def test_rust_bridge_fs_and_backup_helpers_end_to_end(tmp_path):
    if not rust_bridge.is_rust_accelerated():
        pytest.skip("Rust hasher shared library is unavailable")
    # 1. scrub_stale_zero_byte_files_rust
    data_root = tmp_path / "webdav"
    (data_root / "nested").mkdir(parents=True)
    stale = data_root / "nested" / "__upload_part_01"
    keep_empty = data_root / "nested" / "user_empty.txt"
    stale.write_bytes(b"")
    keep_empty.write_bytes(b"")
    old = time.time() - 3600
    os.utime(str(stale), (old, old))
    os.utime(str(keep_empty), (old, old))

    res = rust_bridge.scrub_stale_zero_byte_files_rust([str(data_root)], max_seconds=5.0, min_age_seconds=60.0)
    assert res is not None and res[0] == 1
    assert not stale.exists()
    assert keep_empty.exists()

    # 2. create_private_backup_tar_gz_rust
    bkp_dir = tmp_path / "backups"
    bkp_dir.mkdir()
    src_cfg = tmp_path / "fan_custom.json"
    src_cfg.write_text('{"mode":"auto"}', encoding="utf-8")
    dst_tar = bkp_dir / "Backup_NAS 02122026 133000.tar.gz"
    bkp = rust_bridge.create_private_backup_tar_gz_rust(
        str(dst_tar),
        [(str(src_cfg), "opt/fan_custom.json", False), (str(tmp_path / "absent.conf"), "etc/absent.conf", False)],
        "02/12/2026 13:30:00",
        hostname="TestNAS",
        webdav_root=str(data_root),
    )
    assert bkp is not None and bkp["ok"] is True
    assert bkp["included_count"] == 1
    with tarfile.open(str(dst_tar), "r:gz") as tf:
        names = set(tf.getnames())
        assert "opt/fan_custom.json" in names
        assert "manifest.json" in names



def test_fts_sidecar_stays_synced_on_stat_only_bump_and_rebuilds_when_stale(tmp_path, monkeypatch):
    db_path = tmp_path / "nas_index.db"
    fts_path = tmp_path / "nas_index.db.fts.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE index_state (
            id INTEGER PRIMARY KEY,
            root TEXT,
            generation INTEGER,
            catalogue_revision INTEGER,
            ready INTEGER,
            incomplete_reason TEXT,
            scanned_at REAL,
            built INTEGER
        );
        INSERT INTO index_state VALUES (1, '/srv/data', 3, 10, 1, '', 1800000000.0, 1);
        CREATE TABLE file_index (
            path TEXT PRIMARY KEY,
            name TEXT,
            norm_name TEXT,
            is_dir INTEGER,
            size INTEGER,
            mtime INTEGER,
            mime TEXT,
            parent TEXT
        );
        INSERT INTO file_index VALUES ('nested/recording.ts', 'recording.ts', 'recording.ts', 0, 100, 1000, 'video/mp2t', 'nested/');
        """
    )
    conn.commit()
    conn.close()

    fts_conn = sqlite3.connect(str(fts_path))
    fts_conn.executescript(
        """
        CREATE TABLE fts_meta (
            id INTEGER PRIMARY KEY,
            generation INTEGER NOT NULL,
            catalogue_revision INTEGER NOT NULL,
            row_count INTEGER NOT NULL
        );
        INSERT INTO fts_meta VALUES (1, 3, 10, 1);
        """
    )
    fts_conn.commit()
    fts_conn.close()

    rebuilds = []
    monkeypatch.setattr(rust_bridge, "_find_indexer_binary", lambda: "stub-indexer")
    monkeypatch.setattr(rust_bridge, "build_fts_index", lambda p: rebuilds.append(p) or 1)
    assert rust_bridge.fts_sidecar_is_current(str(db_path)) is True
    assert rust_bridge.schedule_fts_rebuild(str(db_path)) is False
    assert rebuilds == []

    conn = sqlite3.connect(str(db_path))
    conn.execute("UPDATE index_state SET catalogue_revision=11 WHERE id=1")
    conn.commit()
    conn.close()
    assert rust_bridge.fts_sidecar_is_current(str(db_path)) is False
    assert rust_bridge.advance_fts_revision_stat_only(str(db_path), 3, 10, 11) is True
    assert rust_bridge.fts_sidecar_is_current(str(db_path)) is True

    conn = sqlite3.connect(str(db_path))
    conn.execute("UPDATE index_state SET catalogue_revision=15 WHERE id=1")
    conn.commit()
    conn.close()
    assert rust_bridge.advance_fts_revision_stat_only(str(db_path), 3, 14, 15) is False
    assert rust_bridge.fts_sidecar_is_current(str(db_path)) is False
    assert rust_bridge.schedule_fts_rebuild(str(db_path)) is True
    deadline = time.time() + 2.0
    while not rebuilds and time.time() < deadline:
        time.sleep(0.01)
    assert rebuilds == [str(db_path)]


def test_api_fast_search_uses_rust_verified_pipeline_and_keeps_fts_synced(tmp_path, monkeypatch):
    if not rust_bridge.is_search_accelerated():
        pytest.skip("Rust nas_indexer binary not available")
    pub_root = tmp_path / "public"
    album = pub_root / "Album Kim Anh"
    album.mkdir(parents=True)
    grown = album / "Kim Anh clip+100%.ts"
    grown.write_bytes(b"old")

    db_path = tmp_path / "search_e2e.db"
    monkeypatch.setattr(nas_api_server, "INDEX_DB_PATH", str(db_path))
    monkeypatch.setattr(nas_api_server, "_get_webdav_public_dir", lambda: str(pub_root))
    monkeypatch.setattr(nas_api_server, "_background_heavy_work_allowed", lambda ignore_user_idle=False: True)
    monkeypatch.setattr(nas_api_server, "_ip_in_whitelist", lambda ip: True)

    nas_api_server._init_index_db()
    scan_res = nas_api_server._scan_file_index(str(pub_root))
    assert scan_res["index_ready"] is True
    assert rust_bridge.build_fts_index(str(db_path)) >= 1
    assert rust_bridge.fts_sidecar_is_current(str(db_path)) is True

    # Grow file in place without changing parent directory stamp
    old_st = grown.stat()
    with grown.open("ab") as fh:
        fh.write(b"-grown-payload-bytes")
    os.utime(str(grown), (old_st.st_atime, old_st.st_mtime + 4))

    with nas_api_server.app.test_client() as client:
        resp = client.get("/api/search", query_string={"q": "kim anh clip+100%"})
        assert resp.status_code == 200
        body = resp.get_json()
        assert body["success"] is True
        assert body["index_ready"] is True
        assert len(body["results"]) == 1
        item = body["results"][0]
        assert item["name"] == "Kim Anh clip+100%.ts"
        assert item["contentLength"] == grown.stat().st_size
        assert "%2B100%25.ts" in item["path"]

    # Catalogue revision advanced on stat-only update AND FTS5 sidecar stayed in sync
    assert rust_bridge.fts_sidecar_is_current(str(db_path)) is True


def test_search_requires_auth_and_batch_mutation_coalesces_db_commits(tmp_path, monkeypatch):
    import backend.nas_api_server as nas_api_server

    pub_root = tmp_path / "public"
    pub_root.mkdir()
    (pub_root / "a.txt").write_bytes(b"alpha")
    (pub_root / "b.txt").write_bytes(b"beta")

    db_path = tmp_path / "coalesce.db"
    monkeypatch.setattr(nas_api_server, "INDEX_DB_PATH", str(db_path))
    monkeypatch.setattr(nas_api_server, "_get_webdav_public_dir", lambda: str(pub_root))
    monkeypatch.setattr(nas_api_server, "_ip_in_whitelist", lambda ip: False)
    monkeypatch.setattr(nas_api_server, "_refresh_authorized_ips_cache", lambda: set())
    monkeypatch.setattr(nas_api_server, "check_auth", lambda u, p: (u, p) == ("admin", "secret"))

    nas_api_server._init_index_db()

    with nas_api_server.app.test_client() as client:
        unauth = client.get("/api/search?q=alpha", environ_base={"REMOTE_ADDR": "203.0.113.55"})
        assert unauth.status_code == 401

        auth_hdr = {"Authorization": "Basic YWRtaW46c2VjcmV0"}
        ok_search = client.get("/api/search?q=alpha", headers=auth_hdr, environ_base={"REMOTE_ADDR": "203.0.113.55"})
        assert ok_search.status_code in (200, 503)

        orig_hash_db = nas_api_server._hash_db
        open_calls = []

        def counted_hash_db():
            open_calls.append(1)
            return orig_hash_db()

        fts_calls = []
        monkeypatch.setattr(nas_api_server, "_hash_db", counted_hash_db)
        if getattr(nas_api_server, "rust_bridge", None) is not None:
            monkeypatch.setattr(nas_api_server.rust_bridge, "schedule_fts_rebuild", lambda p: fts_calls.append(p))

        batch_resp = client.post(
            "/api/files/sync_mutation",
            headers=auth_hdr,
            json={
                "mutations": [
                    {"action": "create", "new_path": "a.txt"},
                    {"action": "invalid_op", "new_path": "bad.txt"},
                    {"action": "create", "new_path": "b.txt"},
                ]
            },
        )
        assert batch_resp.status_code == 207
        payload = batch_resp.get_json()
        assert payload["synced"] == 2
        assert payload["failed"] == 1
        assert len(open_calls) == 1
        assert len(fts_calls) <= 1
