# -*- coding: utf-8 -*-
"""
Tests for Rust-accelerated safe zip compression and decompression.
"""
import os
import sys
import tempfile
import threading
import zipfile
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
import rust_bridge


def test_rust_zip_compression_and_extraction():
    with tempfile.TemporaryDirectory() as tmp_dir:
        src_dir = os.path.join(tmp_dir, "my_folder")
        os.makedirs(src_dir)
        dest_extract = os.path.join(tmp_dir, "extracted")
        os.makedirs(dest_extract)
        zip_file = os.path.join(tmp_dir, "archive.zip")

        # Tạo file mẫu
        with open(os.path.join(src_dir, "file1.txt"), "w") as f:
            f.write("Content of file 1")
        sub_dir = os.path.join(src_dir, "sub")
        os.makedirs(sub_dir)
        with open(os.path.join(sub_dir, "file2.txt"), "w") as f:
            f.write("Content of nested file 2")

        # Test nén zip
        create_res = rust_bridge.create_zip_from_dir_rust(src_dir, zip_file)
        assert create_res is not None
        assert create_res["files_compressed"] == 2
        assert os.path.isfile(zip_file)
        assert create_res["zip_size"] > 0

        # Test giải nén zip
        extracted_count = rust_bridge.extract_zip_safe_rust(zip_file, dest_extract)
        assert extracted_count == 2

        with open(os.path.join(dest_extract, "my_folder", "file1.txt"), "r") as f:
            assert f.read() == "Content of file 1"
        with open(os.path.join(dest_extract, "my_folder", "sub", "file2.txt"), "r") as f:
            assert f.read() == "Content of nested file 2"


@pytest.mark.parametrize("use_rust", [True, False])
def test_api_zip_and_unzip_endpoints(monkeypatch, use_rust):
    import nas_api_server

    with tempfile.TemporaryDirectory() as tmp_dir:
        public_dir = os.path.join(tmp_dir, "webdav_root")
        os.makedirs(public_dir)

        monkeypatch.setattr(nas_api_server, "_get_webdav_public_dir", lambda: public_dir)
        monkeypatch.setattr(nas_api_server, "get_webdav_root", lambda: public_dir)
        monkeypatch.setattr(nas_api_server, "WEBDAV_FILE_ROOT", public_dir)
        monkeypatch.setattr(nas_api_server, "_ip_in_whitelist", lambda ip: True)
        if not use_rust:
            monkeypatch.setattr(nas_api_server, "rust_bridge", None)

        folder_to_zip = os.path.join(public_dir, "my_docs")
        os.makedirs(folder_to_zip)
        with open(os.path.join(folder_to_zip, "doc.txt"), "w") as f:
            f.write("Important Document")

        client = nas_api_server.app.test_client()

        # 1. Test POST /api/zip
        resp = client.post("/api/zip", json={"path": "/webdav/my_docs"})
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["result"] == "ok"
        assert data["files_compressed"] == 1
        zip_path = os.path.join(public_dir, "my_docs.zip")
        assert os.path.isfile(zip_path)
        with zipfile.ZipFile(zip_path) as archive:
            assert archive.testzip() is None
            assert archive.read("my_docs/doc.txt") == b"Important Document"

        # Xoa thu muc goc de chuan bi test unzip
        import shutil
        shutil.rmtree(folder_to_zip)
        assert not os.path.exists(folder_to_zip)

        # 2. Test POST /api/unzip
        if not use_rust:
            monkeypatch.delattr(zipfile.ZipInfo, "is_dir", raising=False)
        unzip_resp = client.post("/api/unzip", json={"path": "/webdav/my_docs.zip"})
        assert unzip_resp.status_code == 200
        unzip_data = unzip_resp.get_json()
        assert unzip_data["result"] == "ok"
        assert unzip_data["extracted"] >= 1
        assert os.path.isfile(os.path.join(folder_to_zip, "doc.txt"))


def test_zip_creation_failure_keeps_existing_archive(monkeypatch, tmp_path):
    import nas_api_server

    public_dir = str(tmp_path)
    monkeypatch.setattr(nas_api_server, "_get_webdav_public_dir", lambda: public_dir)
    monkeypatch.setattr(nas_api_server, "get_webdav_root", lambda: public_dir)
    monkeypatch.setattr(nas_api_server, "WEBDAV_FILE_ROOT", public_dir)
    monkeypatch.setattr(nas_api_server, "_ip_in_whitelist", lambda ip: True)
    monkeypatch.setattr(nas_api_server, "rust_bridge", None)
    source = tmp_path / "docs"
    source.mkdir()
    (source / "doc.txt").write_bytes(b"new file")
    zip_path = tmp_path / "docs.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr("previous.txt", b"existing file")
    original = zip_path.read_bytes()

    def fail_write(archive, *args):
        archive.writestr("incomplete.txt", b"partial output")
        assert zip_path.read_bytes() == original
        raise OSError("simulated disk write error")

    monkeypatch.setattr(zipfile.ZipFile, "write", fail_write)
    response = nas_api_server.app.test_client().post("/api/zip", json={"path": "/webdav/docs"})
    assert response.status_code == 500
    assert zip_path.read_bytes() == original
    assert not list(tmp_path.glob(".nas-zip-*"))


def test_zip_progress_reports_bytes_before_single_file_finishes(monkeypatch, tmp_path):
    import nas_api_server

    public_dir = str(tmp_path)
    monkeypatch.setattr(nas_api_server, "_get_webdav_public_dir", lambda: public_dir)
    monkeypatch.setattr(nas_api_server, "get_webdav_root", lambda: public_dir)
    monkeypatch.setattr(nas_api_server, "WEBDAV_FILE_ROOT", public_dir)
    monkeypatch.setattr(nas_api_server, "_ip_in_whitelist", lambda ip: True)
    monkeypatch.setattr(nas_api_server, "rust_bridge", None)
    contents = b"x" * (3 * 1024 * 1024)
    with zipfile.ZipFile(str(tmp_path / "sample.zip"), "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("single.bin", contents)

    halfway = threading.Event()
    resume = threading.Event()
    read = zipfile.ZipExtFile.read

    def pause_after_first_chunk(stream, size=-1):
        if stream.tell() == 1024 * 1024:
            halfway.set()
            assert resume.wait(10)
        return read(stream, size)

    monkeypatch.setattr(zipfile.ZipExtFile, "read", pause_after_first_chunk)
    job_id = "a" * 32
    status_url = "/api/file/unzip/progress/" + job_id
    results = []

    def extract():
        results.append(nas_api_server.app.test_client().post("/api/file/unzip", json={
            "path": "/webdav/sample.zip", "progress_id": job_id,
        }))

    worker = threading.Thread(target=extract)
    worker.start()
    try:
        assert halfway.wait(5)
        snapshot = nas_api_server.app.test_client().get(status_url)
        assert snapshot.get_json() == {"total_bytes": len(contents), "written_bytes": 1024 * 1024}
    finally:
        resume.set()
        worker.join(10)
    assert not worker.is_alive()
    assert results[0].get_json() == {"result": "ok", "extracted": 1}
    assert (tmp_path / "single.bin").read_bytes() == contents
    assert nas_api_server.app.test_client().get(status_url).status_code == 404
