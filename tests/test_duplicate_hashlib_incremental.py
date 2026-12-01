# -*- coding: utf-8 -*-
"""Verify the duplicate-hash flow with a chunked test double for the Rust verifier."""

import hashlib
import os
import sys
import types

import pytest

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BACKEND_DIR = os.path.join(ROOT_DIR, "backend")
for p in (ROOT_DIR, BACKEND_DIR):
    if p not in sys.path:
        sys.path.insert(0, p)

import nas_api_server as srv


def _install_hash_test_doubles(monkeypatch):
    fake = types.ModuleType("fcntl")
    fake.F_GETLEASE = 1025
    fake.F_RDLCK = 0
    fake.F_UNLCK = 2
    fake.fcntl = lambda fd, cmd, *args: fake.F_RDLCK
    monkeypatch.setitem(sys.modules, "fcntl", fake)
    monkeypatch.setattr(
        srv, "rust_bridge", types.SimpleNamespace(compute_duplicate_sha256_fd=_hash_fd)
    )


def _hash_fd(fd):
    digest = hashlib.sha256()
    while True:
        chunk = os.read(fd, 64 * 1024)
        if not chunk:
            return digest.hexdigest()
        digest.update(chunk)


def _big_file(tmp_path, size=200000):
    """A file larger than one 64KiB block to exercise the incremental loop."""
    payload = os.urandom(size)
    p = tmp_path / "big.bin"
    p.write_bytes(payload)
    return p, payload


def test_duplicate_compute_hash_incremental_fd_matches_hashlib(tmp_path, monkeypatch):
    _install_hash_test_doubles(monkeypatch)
    sample, payload = _big_file(tmp_path)
    expected_sha = hashlib.sha256(payload).hexdigest()

    st = os.stat(str(sample))
    info = {
        "path": "AutoBackup/big.bin",
        "physical": str(sample),
        "size": len(payload),
        "mtime_ns": getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)),
        "file_id": "%s:%s" % (st.st_dev, st.st_ino),
        "version": "a" * 64,
    }
    saved_store = {}

    monkeypatch.setattr(srv, "_duplicate_file_info", lambda rel: dict(info))

    def _fake_lookup(file_info, require_server_provenance=False):
        assert require_server_provenance is True
        return saved_store.get(file_info["file_id"], "")

    monkeypatch.setattr(srv, "_duplicate_lookup", _fake_lookup)
    monkeypatch.setattr(
        srv,
        "_duplicate_open_lease",
        lambda _i: os.open(info["physical"], os.O_RDONLY | getattr(os, "O_BINARY", 0)),
    )
    monkeypatch.setattr(srv, "_duplicate_stat_version", lambda _st: info["version"])

    def _fake_save(path, version, sha256, provenance="client"):
        assert path == info["path"]
        assert version == info["version"]
        assert provenance == "server_lease"
        saved_store[info["file_id"]] = sha256
        return info

    monkeypatch.setattr(srv, "_duplicate_save_hash", _fake_save)

    first = srv._duplicate_compute_hash("AutoBackup/big.bin", info["version"])
    assert first["sha256"] == expected_sha, first["sha256"]
    assert first["cached"] is False
    assert first["version"] == info["version"]

    # Second call hits the verified_file_hashes cache immediately.
    second = srv._duplicate_compute_hash("AutoBackup/big.bin", info["version"])
    assert second["sha256"] == expected_sha
    assert second["cached"] is True


def test_duplicate_compute_hash_fd_read_version_change(tmp_path, monkeypatch):
    _install_hash_test_doubles(monkeypatch)
    sample, payload = _big_file(tmp_path)

    st = os.stat(str(sample))
    info = {
        "path": "AutoBackup/big.bin",
        "physical": str(sample),
        "size": len(payload),
        "mtime_ns": getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)),
        "file_id": "%s:%s" % (st.st_dev, st.st_ino),
        "version": "a" * 64,
    }

    monkeypatch.setattr(srv, "_duplicate_file_info", lambda rel: dict(info))

    def _fake_lookup(_info, require_server_provenance=False):
        assert require_server_provenance is True
        return ""

    monkeypatch.setattr(srv, "_duplicate_lookup", _fake_lookup)

    def _unexpected_save(*args, **kwargs):
        pytest.fail("must not save a hash for a changed file")

    monkeypatch.setattr(srv, "_duplicate_save_hash", _unexpected_save)
    open_fd = [None]

    def _fake_open_lease(_i):
        fd = os.open(info["physical"], os.O_RDONLY | getattr(os, "O_BINARY", 0))
        # simulate open-time version check inside _duplicate_open_lease
        if _fake_stat_version(os.fstat(fd)) != info["version"]:
            os.close(fd)
            raise ValueError("File changed before writer exclusion")
        open_fd[0] = fd
        return fd

    monkeypatch.setattr(srv, "_duplicate_open_lease", _fake_open_lease)

    # Open-time check passes; post-read check fails => version changed during verification.
    calls = [0]

    def _fake_stat_version(_st):
        calls[0] += 1
        if calls[0] == 1:
            return info["version"]  # open-time check passes
        return "z" * 64  # post-read check fails

    monkeypatch.setattr(srv, "_duplicate_stat_version", _fake_stat_version)

    with pytest.raises(ValueError, match="File changed during verification"):
        srv._duplicate_compute_hash("AutoBackup/big.bin", info["version"])
    with pytest.raises(OSError):
        os.fstat(open_fd[0])
