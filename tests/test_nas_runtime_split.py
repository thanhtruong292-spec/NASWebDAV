import ast
import json
import logging
import os
import sqlite3
import stat
import subprocess
import tempfile
import threading
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock


SERVER = Path(__file__).resolve().parents[1] / "backend" / "nas_api_server.py"


def load_functions(*names, **namespace):
    tree = ast.parse(SERVER.read_text(encoding="utf-8"))
    tree.body = [node for node in tree.body
                 if isinstance(node, ast.FunctionDef) and node.name in names]
    exec(compile(tree, str(SERVER), "exec"), namespace)
    return namespace


def test_telemetry_migration_copies_committed_wal_and_runs_once(tmp_path):
    index = tmp_path / "old #index.db"
    telemetry = tmp_path / "nas_telemetry.db"
    ns = load_functions(
        "init_db", "_secure_telemetry_db_files", "_import_legacy_telemetry",
        sqlite3=sqlite3, os=os,
        urllib=urllib, shutil=SimpleNamespace(rmtree=Mock()),
        log=logging.getLogger(__name__), INDEX_DB_PATH=str(index),
        TELEMETRY_DB_PATH=str(telemetry), _cfg_sqlite_timeout=lambda _, default: default,
    )
    old = sqlite3.connect(str(index))
    try:
        old.execute("PRAGMA journal_mode=WAL")
        old.execute("CREATE TABLE system_logs (id INTEGER PRIMARY KEY, type TEXT, module TEXT, message TEXT, timestamp DATETIME)")
        old.execute("CREATE TABLE file_index (path TEXT PRIMARY KEY)")
        old.execute("INSERT INTO system_logs VALUES (42, 'INFO', 'SSH', 'login', '2026-11-29 10:00:00')")
        old.commit()
        ns["init_db"]()
        if os.name == "posix":
            assert stat.S_IMODE(telemetry.stat().st_mode) == 0o600
            telemetry.chmod(0o644)
        old.execute("INSERT INTO system_logs VALUES (43, 'INFO', 'SSH', 'legacy', '2026-11-29 10:00:01')")
        old.commit()
        ns["init_db"]()
        if os.name == "posix":
            assert stat.S_IMODE(telemetry.stat().st_mode) == 0o600
        new = sqlite3.connect(str(telemetry))
        try:
            assert new.execute("SELECT id, message FROM system_logs").fetchall() == [(42, "login")]
            assert new.execute("SELECT 1 FROM sqlite_master WHERE name='file_index'").fetchone() is None
        finally:
            new.close()
        assert old.execute("SELECT COUNT(*) FROM system_logs").fetchone() == (2,)
    finally:
        old.close()


def test_livestream_registry_adopts_matching_process_and_rejects_reused_pid(tmp_path):
    snapshot = tmp_path / "registry.json"
    jobs = {
        "current": {"pid": 5001, "status": "recording", "_proc_identity": "boot:123"},
        "stale": {"pid": 5002, "status": "recording", "_proc_identity": "boot:321"},
    }
    ns = load_functions(
        "_livestream_snapshot_registry_locked", "_write_private_runtime_file",
        "_livestream_reconcile_after_restart", "_livestream_has_leader",
        os=SimpleNamespace(path=os.path, fsync=os.fsync, replace=os.replace,
                           unlink=os.unlink, WNOHANG=1, waitpid=Mock(side_effect=ChildProcessError)),
        json=json, tempfile=tempfile, log=logging.getLogger(__name__),
        _LIVESTREAM_REGISTRY_SNAPSHOT=str(snapshot),
        _LIVESTREAM_RESTART_STATES=("recording", "stopping", "timeout", "finalizing"),
        _livestream_lock=threading.Lock(), _livestream_jobs=jobs,
        _livestream_saved_registry=None, _livestream_proc_identity=lambda pid: "boot:123",
    )
    jobs["current"]["_proc"] = object()
    ns["_livestream_snapshot_registry_locked"]()
    jobs.clear()
    ns["_livestream_reconcile_after_restart"]()
    assert jobs["current"]["pid"] == 5001
    assert "_proc" not in jobs["current"]
    assert jobs["stale"]["pid"] == 0
    assert jobs["stale"]["interrupted_by_restart"]


def test_tiktok_batch_keeps_responses_associated_with_accounts():
    run = Mock()

    def curl(command, **kwargs):
        outputs = [command[index + 1] for index, arg in enumerate(command) if arg == "-o"]
        assert len(outputs) == 3
        Path(outputs[0]).write_text("first", encoding="utf-8")
        Path(outputs[2]).write_text("third", encoding="utf-8")
        return SimpleNamespace(stdout=b"200\n000\n403\n")

    run.side_effect = curl
    ns = load_functions(
        "_check_tiktok_users_live", os=os, tempfile=tempfile, urllib=urllib,
        subprocess=SimpleNamespace(run=run, PIPE=subprocess.PIPE,
                                   SubprocessError=subprocess.SubprocessError),
        _tiktok_cookies_path=lambda: "", _tiktok_effective_html_cap=lambda: 64,
        _parse_tiktok_watch_response=lambda html, code, *_: (html, code),
    )
    assert ns["_check_tiktok_users_live"](["First", "Second", "Third"]) == {
        "first": ("first", "200"), "second": ("", "000"), "third": ("third", "403"),
    }
    run.assert_called_once()


def test_tiktok_observations_do_not_rewrite_watch_state(tmp_path):
    user = {"username": "example", "status": "watching", "last_check": "10:00"}
    write = Mock()
    ns = load_functions(
        "_save_tiktok_watch_state", os=os, json=json, log=logging.getLogger(__name__),
        _TIKTOK_WATCH_MIRROR=str(tmp_path / "watch.json"), _tiktok_watch_saved_state=None,
        _tiktok_watch_state={"users": [user]}, _write_private_runtime_file=write,
    )
    save = ns["_save_tiktok_watch_state"]
    assert save()
    user["last_check"] = "10:01"
    user["last_live"] = "10:01"
    assert save()
    write.assert_called_once()
    user["status"] = "recording"
    assert save()
    assert write.call_count == 2


def test_index_probe_uses_read_only_connection_and_detects_changes(tmp_path):
    db = tmp_path / "index.db"
    root = tmp_path / "media"
    root.mkdir()
    conn = sqlite3.connect(str(db))
    try:
        conn.execute("CREATE TABLE index_state(id INTEGER, ready INTEGER, root TEXT)")
        conn.execute("CREATE TABLE index_directories(path TEXT, stamp TEXT)")
        conn.execute("INSERT INTO index_state VALUES (1, 1, ?)", (str(root),))
        conn.execute("INSERT INTO index_directories VALUES ('', 'stable')")
        conn.commit()
    finally:
        conn.close()
    connect = Mock(wraps=sqlite3.connect)
    stamp = Mock(return_value="stable")
    ns = load_functions(
        "_unchanged_file_index", os=os, urllib=urllib, INDEX_DB_PATH=str(db),
        sqlite3=SimpleNamespace(connect=connect, Error=sqlite3.Error),
        _index_directory_stamp=stamp,
    )
    assert ns["_unchanged_file_index"](str(root))["enumerated_dirs"] == 0
    assert connect.call_args.args[0].endswith("?mode=ro")
    stamp.return_value = "changed"
    assert ns["_unchanged_file_index"](str(root)) is None


def test_trusted_ingress_uses_only_its_real_ip_and_excludes_shared_peer():
    request = SimpleNamespace(remote_addr="::ffff:127.0.0.1", headers={})
    ns = load_functions(
        "_normalized_ip", "_can_remember_ip", "_request_client_ip",
        request=request, _ip_in_trusted_proxy=lambda ip: ip == "127.0.0.1",
    )
    assert ns["_request_client_ip"]() == ""
    request.headers["X-Forwarded-For"] = "192.0.2.12"
    assert ns["_request_client_ip"]() == ""
    request.headers["X-Real-IP"] = "::ffff:192.0.2.20"
    assert ns["_request_client_ip"]() == "192.0.2.20"
    request.remote_addr = "192.0.2.21"
    assert ns["_request_client_ip"]() == "192.0.2.21"


def test_media_resolver_confines_paths_to_public_root(tmp_path):
    root = tmp_path / "share"
    root.mkdir()
    media = root / "hello video.mp4"
    media.touch()
    ns = load_functions("_resolve_webdav_request_path", os=os, urllib=urllib,
                        get_webdav_root=lambda: str(root))
    resolve = ns["_resolve_webdav_request_path"]
    assert resolve("/webdav/hello%20video.mp4") == str(media)
    assert resolve("missing.mp4") == str(root / "missing.mp4")
    assert resolve("../outside.mp4") is None
    assert resolve(".naswebdav/index.db") is None
    assert resolve("cookies.txt") is None
