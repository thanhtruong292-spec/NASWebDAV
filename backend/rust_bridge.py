#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
backend/rust_bridge.py
Module cầu nối (Hybrid Bridge) theo chuẩn rust-anything & Ponytail:
Tự động nạp Rust core engine nếu có mặt trên hệ thống để tăng tốc tính toán;
tự động fallback 100% về Python gốc nếu Rust module vắng mặt hoặc gặp lỗi.
Tương thích hoàn toàn với Python 3.5.3 (không dùng f-strings, type annotations, etc.)
"""

import os
import sys
import time
import json
import codecs
import hashlib
import ctypes
import logging
import sqlite3
import tempfile
import subprocess
import threading
try:
    import urllib.request as _rb_urlreq
except ImportError:
    import urllib as _rb_urlreq
from collections import OrderedDict

log = logging.getLogger("nas_api.rust_bridge")

_RUST_LIB = None
_RUST_AVAILABLE = False
_RUST_CHECKED = False
_RUST_INIT_LOCK = threading.Lock()


def _init_rust_bridge():
    global _RUST_LIB, _RUST_AVAILABLE, _RUST_CHECKED
    if _RUST_CHECKED:
        return _RUST_AVAILABLE

    with _RUST_INIT_LOCK:
        if _RUST_CHECKED:
            return _RUST_AVAILABLE

        # Các đường dẫn tìm kiếm thư viện
        candidates = [
            # Thư mục build cục bộ dev
            os.path.join(os.path.dirname(__file__), "rust_modules", "nas_hasher", "target", "release", "nas_hasher_core.dll"),
            os.path.join(os.path.dirname(__file__), "rust_modules", "nas_hasher", "target", "release", "libnas_hasher_core.so"),
            # Đường dẫn cài đặt trên NAS thực tế
            "/opt/nas_hasher/libnas_hasher_core.so",
            "/usr/local/lib/libnas_hasher_core.so",
        ]

        for p in candidates:
            if os.path.isfile(p):
                try:
                    lib = ctypes.CDLL(p)
                    lib.nas_hasher_sha256.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                    lib.nas_hasher_sha256.restype = ctypes.c_int
                    lib.nas_hasher_md5_1mb.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                    lib.nas_hasher_md5_1mb.restype = ctypes.c_int
                    if hasattr(lib, "nas_hasher_batch_md5_1mb_json"):
                        lib.nas_hasher_batch_md5_1mb_json.argtypes = [ctypes.c_char_p, ctypes.c_int]
                        lib.nas_hasher_batch_md5_1mb_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_find_duplicates_json"):
                        lib.nas_hasher_find_duplicates_json.argtypes = [ctypes.c_char_p, ctypes.c_ulonglong, ctypes.c_int, ctypes.c_int]
                        lib.nas_hasher_find_duplicates_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_find_duplicates_progress_json"):
                        _dup_cb_type = ctypes.CFUNCTYPE(
                            ctypes.c_int,
                            ctypes.c_int,
                            ctypes.c_ulonglong,
                            ctypes.c_ulonglong,
                            ctypes.c_ulonglong,
                            ctypes.c_char_p,
                        )
                        lib.nas_hasher_find_duplicates_progress_json.argtypes = [
                            ctypes.c_char_p,
                            ctypes.c_ulonglong,
                            ctypes.c_int,
                            ctypes.c_int,
                            _dup_cb_type,
                        ]
                        lib.nas_hasher_find_duplicates_progress_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_find_duplicates_cached_json"):
                        _dup_cb_type2 = ctypes.CFUNCTYPE(
                            ctypes.c_int,
                            ctypes.c_int,
                            ctypes.c_ulonglong,
                            ctypes.c_ulonglong,
                            ctypes.c_ulonglong,
                            ctypes.c_char_p,
                        )
                        lib.nas_hasher_find_duplicates_cached_json.argtypes = [
                            ctypes.c_char_p,
                            ctypes.c_ulonglong,
                            ctypes.c_int,
                            ctypes.c_int,
                            ctypes.c_char_p,
                            ctypes.c_char_p,
                            _dup_cb_type2,
                        ]
                        lib.nas_hasher_find_duplicates_cached_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_parse_mp4_json"):
                        lib.nas_hasher_parse_mp4_json.argtypes = [ctypes.c_char_p]
                        lib.nas_hasher_parse_mp4_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_generate_thumb"):
                        lib.nas_hasher_generate_thumb.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
                        lib.nas_hasher_generate_thumb.restype = ctypes.c_int
                    if hasattr(lib, "nas_hasher_frame_brightness"):
                        lib.nas_hasher_frame_brightness.argtypes = [ctypes.c_char_p]
                        lib.nas_hasher_frame_brightness.restype = ctypes.c_double
                    if hasattr(lib, "nas_hasher_ahash"):
                        lib.nas_hasher_ahash.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                        lib.nas_hasher_ahash.restype = ctypes.c_int
                    if hasattr(lib, "nas_hasher_batch_ahash_json"):
                        lib.nas_hasher_batch_ahash_json.argtypes = [ctypes.c_char_p, ctypes.c_int]
                        lib.nas_hasher_batch_ahash_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_read_exif_json"):
                        lib.nas_hasher_read_exif_json.argtypes = [ctypes.c_char_p]
                        lib.nas_hasher_read_exif_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_read_batch_exif_json"):
                        lib.nas_hasher_read_batch_exif_json.argtypes = [ctypes.c_char_p, ctypes.c_int]
                        lib.nas_hasher_read_batch_exif_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_extract_zip_json"):
                        lib.nas_hasher_extract_zip_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                        lib.nas_hasher_extract_zip_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_create_zip_json"):
                        lib.nas_hasher_create_zip_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                        lib.nas_hasher_create_zip_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_merge_ts_segments_json"):
                        lib.nas_hasher_merge_ts_segments_json.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p]
                        lib.nas_hasher_merge_ts_segments_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_fast_copy_file_json"):
                        lib.nas_hasher_fast_copy_file_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p]
                        lib.nas_hasher_fast_copy_file_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_extract_tar_json"):
                        lib.nas_hasher_extract_tar_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                        lib.nas_hasher_extract_tar_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_extract_tar_batch_json"):
                        lib.nas_hasher_extract_tar_batch_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                        lib.nas_hasher_extract_tar_batch_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_parse_media_header_json"):
                        lib.nas_hasher_parse_media_header_json.argtypes = [ctypes.c_char_p]
                        lib.nas_hasher_parse_media_header_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_dir_usage_json"):
                        lib.nas_hasher_dir_usage_json.argtypes = [ctypes.c_char_p, ctypes.c_ulonglong, ctypes.c_double]
                        lib.nas_hasher_dir_usage_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_scan_broken_mp4_json"):
                        lib.nas_hasher_scan_broken_mp4_json.argtypes = [ctypes.c_char_p, ctypes.c_int]
                        lib.nas_hasher_scan_broken_mp4_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_check_thumbs_exists_json"):
                        lib.nas_hasher_check_thumbs_exists_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulonglong,
                            ctypes.c_char_p, ctypes.c_int,
                        ]
                        lib.nas_hasher_check_thumbs_exists_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_parse_tiktok_room_json"):
                        lib.nas_hasher_parse_tiktok_room_json.argtypes = [ctypes.c_char_p]
                        lib.nas_hasher_parse_tiktok_room_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_extract_tiktok_urls_json"):
                        lib.nas_hasher_extract_tiktok_urls_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulonglong,
                        ]
                        lib.nas_hasher_extract_tiktok_urls_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_clean_temp_tree_json"):
                        lib.nas_hasher_clean_temp_tree_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_ulonglong, ctypes.c_double,
                            ctypes.c_double, ctypes.c_int, ctypes.c_int,
                        ]
                        lib.nas_hasher_clean_temp_tree_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_publish_image_thumb_json"):
                        lib.nas_hasher_publish_image_thumb_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int,
                        ]
                        lib.nas_hasher_publish_image_thumb_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_sys_snapshot_json"):
                        lib.nas_hasher_sys_snapshot_json.argtypes = [
                            ctypes.c_int, ctypes.c_int, ctypes.c_char_p,
                        ]
                        lib.nas_hasher_sys_snapshot_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_hdd_idle_seconds"):
                        lib.nas_hasher_hdd_idle_seconds.argtypes = [ctypes.c_char_p]
                        lib.nas_hasher_hdd_idle_seconds.restype = ctypes.c_ulonglong
                    if hasattr(lib, "nas_hasher_reclaim_resources_json"):
                        lib.nas_hasher_reclaim_resources_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_ulonglong,
                        ]
                        lib.nas_hasher_reclaim_resources_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_parse_smart_json"):
                        lib.nas_hasher_parse_smart_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p,
                        ]
                        lib.nas_hasher_parse_smart_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_cpu_temp_mc"):
                        lib.nas_hasher_cpu_temp_mc.argtypes = []
                        lib.nas_hasher_cpu_temp_mc.restype = ctypes.c_int
                    if hasattr(lib, "nas_hasher_system_health_probe_json"):
                        lib.nas_hasher_system_health_probe_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p,
                        ]
                        lib.nas_hasher_system_health_probe_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_proc_group_members_json"):
                        lib.nas_hasher_proc_group_members_json.argtypes = [ctypes.c_int]
                        lib.nas_hasher_proc_group_members_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_scrub_zero_byte_json"):
                        lib.nas_hasher_scrub_zero_byte_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_double, ctypes.c_double,
                        ]
                        lib.nas_hasher_scrub_zero_byte_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_clean_trash_json"):
                        lib.nas_hasher_clean_trash_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_double,
                        ]
                        lib.nas_hasher_clean_trash_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_clean_shallow_tmp_json"):
                        lib.nas_hasher_clean_shallow_tmp_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_double, ctypes.c_double,
                            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int,
                        ]
                        lib.nas_hasher_clean_shallow_tmp_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_clean_livestream_junk_json"):
                        lib.nas_hasher_clean_livestream_junk_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p,
                        ]
                        lib.nas_hasher_clean_livestream_junk_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_max_prefix_file_size"):
                        lib.nas_hasher_max_prefix_file_size.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p,
                        ]
                        lib.nas_hasher_max_prefix_file_size.restype = ctypes.c_ulonglong
                    if hasattr(lib, "nas_hasher_eval_tiktok_watch_batch_json"):
                        lib.nas_hasher_eval_tiktok_watch_batch_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_ulonglong,
                        ]
                        lib.nas_hasher_eval_tiktok_watch_batch_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_create_backup_tar_gz_json"):
                        lib.nas_hasher_create_backup_tar_gz_json.argtypes = [
                            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p,
                            ctypes.c_char_p, ctypes.c_char_p,
                        ]
                        lib.nas_hasher_create_backup_tar_gz_json.restype = ctypes.c_void_p
                    if hasattr(lib, "nas_hasher_free_string"):
                        lib.nas_hasher_free_string.argtypes = [ctypes.c_void_p]
                        lib.nas_hasher_free_string.restype = None
                    _RUST_LIB = lib
                    _RUST_AVAILABLE = True
                    _RUST_CHECKED = True
                    log.info("Rust accelerated engine loaded successfully from: %s", p)
                    return True
                except Exception as e:
                    log.warning("Failed to load Rust engine at %s: %s", p, e)

        _RUST_AVAILABLE = False
        _RUST_CHECKED = True
        return False


def is_rust_accelerated():
    """Kiểm tra xem hệ thống có đang được tăng tốc bằng Rust hay không."""
    return _init_rust_bridge()


def compute_fast_sha256(filepath):
    """
    Tính SHA256 toàn bộ file.
    Ưu tiên Rust qua C-ABI; tự động fallback về hashlib nếu có sự cố.
    """
    if _init_rust_bridge():
        try:
            buf = ctypes.create_string_buffer(65)
            ret = _RUST_LIB.nas_hasher_sha256(filepath.encode("utf-8"), buf)
            if ret == 0:
                return buf.value.decode("ascii")
        except Exception as e:
            log.warning("Rust sha256 failed, fallback to python: %s", e)

    # Fallback Python 3.5.3 chuẩn
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def compute_fast_md5_1mb(filepath):
    """
    Tính MD5 của 1MB đầu tiên.
    Ưu tiên Rust qua C-ABI; tự động fallback về hashlib nếu có sự cố.
    """
    if _init_rust_bridge():
        try:
            buf = ctypes.create_string_buffer(33)
            ret = _RUST_LIB.nas_hasher_md5_1mb(filepath.encode("utf-8"), buf)
            if ret == 0:
                return buf.value.decode("ascii")
        except Exception as e:
            log.warning("Rust md5_1mb failed, fallback to python: %s", e)

    # Fallback Python 3.5.3 chuẩn
    with open(filepath, "rb") as f:
        chunk = f.read(1048576)
        return hashlib.md5(chunk).hexdigest()


def _find_indexer_binary():
    candidates = [
        os.path.join(os.path.dirname(__file__), "rust_modules", "nas_indexer", "target", "release", "nas_indexer.exe"),
        os.path.join(os.path.dirname(__file__), "rust_modules", "nas_indexer", "target", "release", "nas_indexer"),
        "/opt/nas_hasher/nas_indexer",
        "/usr/local/bin/nas_indexer",
    ]
    for p in candidates:
        if os.path.isfile(p):
            return p
    return None


def is_indexer_accelerated():
    """Kiểm tra xem module nas_indexer (Rust) có khả dụng hay không."""
    return _find_indexer_binary() is not None


def transfer_duplicate_cache_rust(operation, db_path, tsv_path, prefix, scanned_at, timeout):
    """Transfer TSV in an isolated SQLite process without blocking the RPC lanes."""
    binary = _find_indexer_binary()
    if not binary:
        return None
    try:
        output = subprocess.check_output(
            [binary, "duplicate-cache-" + operation, db_path, tsv_path, prefix,
             str(scanned_at), str(int(timeout * 1000))],
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        return int(output.decode("ascii").strip())
    except (OSError, subprocess.CalledProcessError, ValueError):
        return None


def write_duplicate_manifest_rust(db_path, root, boundary, scope, output, snapshot, timeout, check_cancelled):
    """Write JSONL in a separate SQLite process. Return -1 for a changed snapshot."""
    binary = _find_indexer_binary()
    if not binary:
        return None
    generation, revision = snapshot
    check_cancelled()
    with subprocess.Popen(
        [binary, "duplicate-manifest", db_path, root, boundary, scope, output,
         str(generation), str(revision), str(int(timeout * 1000))],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    ) as proc:
        try:
            while True:
                try:
                    stdout, stderr = proc.communicate(timeout=0.25)
                    break
                except subprocess.TimeoutExpired:
                    check_cancelled()
        finally:
            if proc.poll() is None:
                try:
                    proc.kill()
                except OSError:
                    pass
        check_cancelled()
        if proc.returncode == 3:
            return -1
        if proc.returncode == 1 and stderr.strip() == b"Unknown command: duplicate-manifest":
            return None
        if proc.returncode != 0:
            raise ValueError(stderr.decode("utf-8", errors="ignore").strip() or
                             "Không tạo được manifest quét trùng")
        total = int(stdout.decode("ascii").strip())
        if total < 0:
            raise ValueError("Số tệp trong manifest không hợp lệ")
        return total


class _RustIndexerStream(object):
    """
    Iterator đọc luồng JSON theo khối 64KB từ stdout của tiến trình nas_indexer.
    Dùng UTF-8 incremental decoder dùng chung cho toàn stream để không cắt đứt
    ký tự đa byte (tiếng Việt) nằm vắt qua ranh giới 65.536 byte.
    Tương thích Python 3.5.3, dọn dẹp tiến trình an toàn khi kết thúc hoặc GeneratorExit.
    """
    def __init__(self, proc, first_chunk, decoder=None):
        self._proc = proc
        self._first_chunk = first_chunk
        self._decoder = decoder or codecs.getincrementaldecoder("utf-8")(errors="ignore")
        self._closed = False

    def __iter__(self):
        return self

    def __next__(self):
        if self._closed:
            raise StopIteration
        if self._first_chunk is not None:
            chunk = self._first_chunk
            self._first_chunk = None
            if chunk:
                return chunk
        while True:
            raw = self._proc.stdout.read(65536)
            if not raw:
                tail = self._decoder.decode(b"", final=True)
                self.close()
                if tail:
                    return tail
                raise StopIteration
            text = self._decoder.decode(raw, final=False)
            if text:
                return text

    def next(self):
        return self.__next__()

    def close(self):
        if not self._closed:
            self._closed = True
            try:
                self._proc.stdout.close()
            except Exception:
                pass
            try:
                self._proc.stderr.close()
            except Exception:
                pass
            if self._proc.poll() is None:
                try:
                    self._proc.terminate()
                    try:
                        self._proc.wait(timeout=0.5)
                    except Exception:
                        pass
                except Exception:
                    pass


def stream_fast_index(db_path):
    """
    Tạo stream JSON trực tiếp từ nas_indexer core (Rust).
    Trả về _RustIndexerStream nếu đọc được chunk đầu hợp lệ;
    Trả về None nếu không có binary hoặc lỗi đọc để tự động fallback về Python.
    """
    bin_path = _find_indexer_binary()
    if not bin_path or not os.path.isfile(db_path):
        return None

    try:
        stdin_dest = getattr(subprocess, "DEVNULL", None) or subprocess.PIPE
        proc = subprocess.Popen(
            [bin_path, "stream", db_path],
            stdin=stdin_dest,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE
        )
        first_raw = proc.stdout.read(65536)
        if not first_raw:
            err_raw = proc.stderr.read()
            err_msg = err_raw.decode("utf-8", errors="ignore") if err_raw else ""
            log.warning("Rust nas_indexer produced no data (code %s): %s", proc.poll(), err_msg)
            try:
                proc.stdout.close()
                proc.stderr.close()
            except Exception:
                pass
            if proc.poll() is None:
                try:
                    proc.terminate()
                    try:
                        proc.wait(timeout=0.5)
                    except Exception:
                        pass
                except Exception:
                    pass
            return None

        decoder = codecs.getincrementaldecoder("utf-8")(errors="ignore")
        first_chunk = decoder.decode(first_raw, final=False)
        return _RustIndexerStream(proc, first_chunk, decoder=decoder)
    except Exception as e:
        log.warning("Failed to start Rust nas_indexer: %s", e)
        return None


_INDEXER_LIB = None
_INDEXER_LIB_CHECKED = False
_INDEXER_INIT_LOCK = threading.Lock()


def _init_indexer_lib():
    global _INDEXER_LIB, _INDEXER_LIB_CHECKED
    if _INDEXER_LIB_CHECKED:
        return _INDEXER_LIB is not None

    with _INDEXER_INIT_LOCK:
        if _INDEXER_LIB_CHECKED:
            return _INDEXER_LIB is not None

        candidates = [
            os.path.join(os.path.dirname(__file__), "rust_modules", "nas_indexer", "target", "release", "nas_indexer_core.dll"),
            os.path.join(os.path.dirname(__file__), "rust_modules", "nas_indexer", "target", "release", "libnas_indexer_core.so"),
            "/opt/nas_hasher/libnas_indexer_core.so",
            "/usr/local/lib/libnas_indexer_core.so",
        ]

        for p in candidates:
            if os.path.isfile(p):
                try:
                    lib = ctypes.CDLL(p)
                    lib.nas_indexer_remove_diacritics.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
                    lib.nas_indexer_remove_diacritics.restype = ctypes.c_int
                    lib.nas_indexer_free_string.argtypes = [ctypes.c_void_p]
                    lib.nas_indexer_free_string.restype = None
                    if hasattr(lib, "nas_indexer_scan_dir_json"):
                        lib.nas_indexer_scan_dir_json.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
                        lib.nas_indexer_scan_dir_json.restype = ctypes.c_void_p
                    _INDEXER_LIB = lib
                    _INDEXER_LIB_CHECKED = True
                    log.info("Rust indexer C-ABI loaded successfully from: %s", p)
                    return True
                except Exception as e:
                    log.warning("Failed to load Rust indexer C-ABI at %s: %s", p, e)

        _INDEXER_LIB_CHECKED = True
        return False


_INDEXER_FAST_OPS = frozenset((
    "search", "search_verified", "photos_timeline", "media_page", "recent_media",
    "scan_directory", "top_dirs_usage", "storage_summary",
))
_INDEXER_RPC_LANES = {
    "read": {"lock": threading.Lock(), "proc": None},
    "batch": {"lock": threading.Lock(), "proc": None},
}


def _close_indexer_rpc_locked(lane):
    proc = lane["proc"]
    lane["proc"] = None
    if proc is None:
        return
    for stream_name in ("stdin", "stdout", "stderr"):
        st = getattr(proc, stream_name, None)
        if st is not None:
            try:
                st.close()
            except Exception:
                pass
    if proc.poll() is None:
        try:
            proc.terminate()
            try:
                proc.wait(timeout=0.5)
            except Exception:
                proc.kill()
        except Exception:
            pass


def _call_indexer_rpc(payload):
    """Execute a SQLite query inside the isolated persistent `nas_indexer rpc` worker process.

    CRITICAL: Never open SQLite databases via bundled rusqlite inside the Python process when
    Python's own sqlite3 (system libsqlite3.so.0) holds WAL/fcntl locks on the same inode —
    closing any secondary FD in the same PID strips all POSIX fcntl advisory locks!
    """
    lane = _INDEXER_RPC_LANES["read" if payload.get("op") in _INDEXER_FAST_OPS else "batch"]
    bin_path = _find_indexer_binary()
    if not bin_path:
        return (False, None)
    raw_req = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
    with lane["lock"]:
        for _attempt in (0, 1):
            proc = lane["proc"]
            if proc is None or proc.poll() is not None:
                _close_indexer_rpc_locked(lane)
                try:
                    stderr_dest = getattr(subprocess, "DEVNULL", None) or subprocess.PIPE
                    proc = subprocess.Popen(
                        [bin_path, "rpc"],
                        stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,
                        stderr=stderr_dest
                    )
                    lane["proc"] = proc
                except Exception as e:
                    log.warning("Failed to spawn nas_indexer rpc worker: %s", e)
                    return (True, None)
            try:
                proc.stdin.write(raw_req)
                proc.stdin.flush()
                raw_line = proc.stdout.readline()
                if not raw_line:
                    _close_indexer_rpc_locked(lane)
                    continue
                resp = json.loads(raw_line.decode("utf-8", errors="ignore"))
                if isinstance(resp, dict) and resp.get("ok"):
                    return (True, resp.get("data"))
                return (True, None)
            except Exception as e:
                log.warning("nas_indexer rpc call (%s) failed: %s", payload.get("op"), e)
                _close_indexer_rpc_locked(lane)
        return (True, None)


def plan_orphan_hash_sweep_rust(db_path, root, smb_roots):
    if not db_path or not os.path.isfile(db_path) or not root:
        return None
    handled, rpc_plan = _call_indexer_rpc({
        "op": "orphan_hash_plan",
        "db_path": str(db_path),
        "expected_root": str(root),
        "smb_roots": [str(r) for r in (smb_roots or ())],
    })
    if handled and isinstance(rpc_plan, dict) and all(isinstance(rpc_plan.get(k), list) for k in ("hashes", "verified")):
        return rpc_plan
    binary = _find_indexer_binary()
    if not binary:
        return None
    try:
        result = subprocess.run([binary, "orphan-hash-plan", db_path, root,
                                 json.dumps(smb_roots, ensure_ascii=False)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=45)
        if result.returncode == 0:
            plan = json.loads(result.stdout.decode("utf-8"))
            if isinstance(plan, dict) and all(isinstance(plan.get(key), list) for key in ("hashes", "verified")):
                return plan
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return None


def plan_orphan_thumbnail_sweep_rust(db_path, root, thumb_dir_name=".thumbs"):
    if not db_path or not os.path.isfile(db_path) or not root:
        return None
    tdir = str(thumb_dir_name or ".thumbs")
    handled, rpc_plan = _call_indexer_rpc({
        "op": "orphan_thumb_plan",
        "db_path": str(db_path),
        "expected_root": str(root),
        "thumb_dir_name": tdir,
    })
    if handled:
        if isinstance(rpc_plan, dict) and isinstance(rpc_plan.get("names"), list):
            return rpc_plan
        if rpc_plan is None and tdir == ".thumbs":
            return None
    binary = _find_indexer_binary()
    if not binary:
        return None
    try:
        cmd = [binary, "orphan-thumb-plan", db_path, root]
        if tdir != ".thumbs":
            cmd.append(tdir)
        result = subprocess.run(cmd,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=20)
        if result.returncode == 0:
            plan = json.loads(result.stdout.decode("utf-8"))
            if isinstance(plan, dict) and isinstance(plan.get("names"), list):
                return plan
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return None


def query_legacy_videos_rust(db_path, root, limit):
    _, plan = _call_indexer_rpc({
        "op": "legacy_videos", "db_path": str(db_path), "expected_root": root, "limit": limit,
    })
    return plan if isinstance(plan, dict) and plan.get("ready") else None


def query_top_dirs_usage_rust(db_path, root):
    _, summary = _call_indexer_rpc({
        "op": "top_dirs_usage", "db_path": str(db_path), "expected_root": root,
    })
    return summary if isinstance(summary, dict) else None


def query_media_page_rust(db_path, after_path, limit):
    """Return catalogue candidates through an isolated, read-only Rust process."""
    _, page = _call_indexer_rpc({
        "op": "media_page",
        "db_path": str(db_path),
        "after_path": str(after_path or ""),
        "limit": int(limit),
        "include_total": False,
    })
    return page if isinstance(page, dict) else None


def query_work_files_page_rust(db_path, expected_root, job_name, cursor, limit,
                               include_total, expected_revision, now_secs, freshness_secs):
    _, page = _call_indexer_rpc({
        "op": "work_files_page",
        "db_path": str(db_path),
        "expected_root": expected_root,
        "job_name": job_name,
        "cursor": cursor,
        "limit": limit,
        "include_total": include_total,
        "expected_revision": expected_revision,
        "now_secs": now_secs,
        "freshness_secs": freshness_secs,
    })
    return page if isinstance(page, dict) else None


def is_search_accelerated():
    """Kiểm tra tiến trình Rust phục vụ truy vấn tìm kiếm."""
    return _find_indexer_binary() is not None


def remove_diacritics(text):
    """
    Xóa dấu tiếng Việt & dấu phụ Latin bằng Rust C-ABI.
    Trả về None nếu thư viện Rust chưa sẵn sàng để caller fallback về Python.
    """
    if not text:
        return ""
    if not _init_indexer_lib():
        return None
    try:
        raw = str(text).encode("utf-8")
        buf_size = len(raw) + 16
        buf = ctypes.create_string_buffer(buf_size)
        ret = _INDEXER_LIB.nas_indexer_remove_diacritics(raw, buf, buf_size)
        if ret >= 0:
            return buf.raw[:ret].decode("utf-8", errors="ignore")
    except Exception as e:
        log.warning("Rust remove_diacritics failed, fallback to python: %s", e)
    return None


def search_file_index(db_path, query, root_param="", limit=300):
    """
    Tìm kiếm trong bảng file_index SQLite qua tiến trình Rust `nas_indexer rpc` độc lập.
    Trả về list các tuple [path, name, is_dir, size, mtime, mime] nếu thành công,
    hoặc None để caller fallback về Python.
    """
    if not db_path or not os.path.isfile(db_path):
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "search",
        "db_path": str(db_path),
        "query": str(query),
        "root": str(root_param or ""),
        "limit": int(limit),
    })
    return rpc_res


def search_file_index_verified(db_path, query, root_param="", limit=300, public_root="", webdav_base=""):
    """
    Tìm kiếm + kiểm tra boundary thư mục (memoized) + lstat song song + tạo URL WebDAV
    trọn gói trong tiến trình `nas_indexer rpc` độc lập.
    Trả về dict {"results": [...], "metadata_updates": [...], "metadata_unavailable": bool}
    hoặc None nếu binary cũ chưa hỗ trợ `search_verified` để caller fallback về Python.
    """
    if not db_path or not os.path.isfile(db_path) or not public_root or not webdav_base:
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "search_verified",
        "db_path": str(db_path),
        "query": str(query),
        "root": str(root_param or ""),
        "limit": int(limit),
        "expected_root": str(public_root),
        "webdav_base": str(webdav_base),
    })
    return rpc_res if isinstance(rpc_res, dict) and isinstance(rpc_res.get("results"), list) else None


_FTS_REBUILD_LOCK = threading.Lock()


def _sqlite_ro_connect(path, timeout=1.0):
    uri = "file:" + _rb_urlreq.pathname2url(os.path.abspath(path)) + "?mode=ro"
    return sqlite3.connect(uri, uri=True, timeout=timeout)


def fts_sidecar_is_current(db_path):
    """Kiểm tra nhanh (<0.1ms) xem <db_path>.fts.db đã khớp (generation, catalogue_revision) hiện tại chưa."""
    if not db_path or not os.path.isfile(db_path):
        return False
    fts_path = str(db_path) + ".fts.db"
    if not os.path.isfile(fts_path):
        return False
    src_conn = None
    fts_conn = None
    try:
        src_conn = _sqlite_ro_connect(db_path, timeout=1.0)
        src_row = src_conn.execute(
            "SELECT generation, catalogue_revision FROM index_state WHERE id=1"
        ).fetchone()
        if not src_row:
            return False
        gen = int(src_row[0] or 0)
        rev = int(src_row[1] or 0)
        if gen <= 0 and rev <= 0:
            return False
        fts_conn = _sqlite_ro_connect(fts_path, timeout=1.0)
        fts_row = fts_conn.execute(
            "SELECT generation, catalogue_revision, row_count FROM fts_meta WHERE id=1"
        ).fetchone()
        if not fts_row:
            return False
        return (
            int(fts_row[0] or 0) == gen
            and int(fts_row[1] or 0) == rev
            and int(fts_row[2] if fts_row[2] is not None else -1) >= 0
        )
    except (OSError, sqlite3.Error, ValueError, TypeError):
        return False
    finally:
        if fts_conn is not None:
            try:
                fts_conn.close()
            except Exception:
                pass
        if src_conn is not None:
            try:
                src_conn.close()
            except Exception:
                pass


def advance_fts_revision_stat_only(db_path, generation, prev_revision, new_revision):
    """Đồng bộ fts_meta khi catalogue_revision chỉ tăng do cập nhật size/mtime (không đổi rowid/norm_name)."""
    if not db_path:
        return False
    fts_path = str(db_path) + ".fts.db"
    if not os.path.isfile(fts_path):
        return False
    gen = int(generation or 0)
    prev_rev = int(prev_revision or 0)
    next_rev = int(new_revision or 0)
    if gen <= 0 or prev_rev < 0 or next_rev <= 0 or next_rev <= prev_rev:
        return False
    _, rpc_res = _call_indexer_rpc({
        "op": "advance_fts_revision",
        "db_path": str(db_path),
        "expected_generation": gen,
        "expected_revision": prev_rev,
        "new_revision": next_rev,
    })
    if isinstance(rpc_res, bool):
        return rpc_res
    conn = None
    try:
        conn = sqlite3.connect(fts_path, timeout=0.2)
        cur = conn.execute(
            "UPDATE fts_meta SET catalogue_revision=? WHERE id=1 AND generation=? AND catalogue_revision=?",
            (next_rev, gen, prev_rev)
        )
        updated = (cur.rowcount > 0)
        conn.commit()
        return updated
    except (OSError, sqlite3.Error):
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def build_fts_index(db_path):
    """
    Xây dựng sidecar FTS5 trigram index (<db_path>.fts.db) bằng tiến trình `nas_indexer build-fts` cô lập.
    Trả về số dòng đã lập chỉ mục (>= 0), hoặc -1 nếu lỗi/chưa sẵn sàng.
    """
    if not db_path or not os.path.isfile(db_path):
        return -1
    bin_path = _find_indexer_binary()
    if bin_path:
        try:
            proc = subprocess.run(
                [bin_path, "build-fts", str(db_path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            if proc.returncode != 0:
                return -1
            out = (proc.stdout or b"").decode("utf-8", errors="ignore")
            for tok in out.split():
                if tok.isdigit():
                    return int(tok)
            return 0
        except Exception as e:
            log.warning("Rust nas_indexer build-fts subprocess failed: %s", e)
            return -1
    return -1


def schedule_fts_rebuild(db_path):
    """Kích hoạt luồng nền dựng lại sidecar FTS5 trigram nếu chưa có luồng nào đang chạy."""
    if not _find_indexer_binary() or not db_path or not os.path.isfile(db_path):
        return False
    if fts_sidecar_is_current(db_path):
        return False
    if not _FTS_REBUILD_LOCK.acquire(False):
        return False

    def _worker():
        try:
            cnt = build_fts_index(db_path)
            if cnt >= 0:
                log.debug("Rust FTS5 trigram sidecar verified (%d rows) for %s", cnt, db_path)
        finally:
            _FTS_REBUILD_LOCK.release()

    try:
        t = threading.Thread(target=_worker, daemon=True)
        t.start()
        return True
    except Exception as e:
        _FTS_REBUILD_LOCK.release()
        log.warning("Khong khoi tao duoc luong FTS rebuild: %s", e)
        return False


def compute_batch_md5_1mb(pairs, workers=4):
    """
    Băm MD5 1MB song song đa luồng (Rust rayon, không GIL) cho danh sách [(url_path, real_path), ...].
    Trả về dict {url_path: md5_hex} nếu thành công, hoặc None để caller fallback về Python.
    """
    if not pairs:
        return {}
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_batch_md5_1mb_json"):
        return None
    ptr = None
    try:
        payload = json.dumps([[str(u), str(p)] for u, p in pairs], ensure_ascii=False).encode("utf-8")
        ptr = _RUST_LIB.nas_hasher_batch_md5_1mb_json(payload, int(workers))
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust batch_md5_1mb failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


_DUP_PROGRESS_CB_TYPE = ctypes.CFUNCTYPE(
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_ulonglong,
    ctypes.c_ulonglong,
    ctypes.c_ulonglong,
    ctypes.c_char_p,
)


def _find_nas_hasher_bin():
    """Tim binary Rust doc lap nas_hasher de chay quet trung lap co lap (tranh SIGBUS ctypes/rayon)."""
    rel_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rust_modules", "nas_hasher", "target", "release")
    if os.name == "nt":
        candidates = [os.path.join(rel_dir, "nas_hasher.exe")]
    else:
        candidates = ["/opt/nas_hasher/nas_hasher", os.path.join(rel_dir, "nas_hasher")]
    for p in candidates:
        if os.path.isfile(p):
            return p
    return None


def duplicate_scanner_available():
    return _find_nas_hasher_bin() is not None


def extract_upload_tar_stream_rust(stream, staging):
    """Return None only when the Rust stream command is unavailable."""
    binary = _find_nas_hasher_bin()
    if not binary:
        return None
    try:
        probe = subprocess.run([binary, "extract-upload-tar-capability"], stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2)
        if probe.returncode != 0 or probe.stdout.strip() != b"1":
            return None
    except (OSError, subprocess.TimeoutExpired):
        return None
    with subprocess.Popen([binary, "extract-upload-tar-stdin", staging], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        received = 0
        try:
            while True:
                chunk = stream.read(256 * 1024)
                if not chunk:
                    break
                proc.stdin.write(chunk)
                received += len(chunk)
            proc.stdin.close()
            result = json.loads(proc.stdout.read().decode("utf-8"))
            if proc.wait() != 0 and result.get("ok"):
                raise OSError("Rust tar worker failed")
            return result if received else {"ok": False, "error": "Empty stream"}
        except BaseException:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            raise


def resumable_upload_writer_available():
    binary = _find_nas_hasher_bin()
    if not binary:
        return False
    try:
        probe = subprocess.run([binary, "append-upload-capability"], stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2)
        return probe.returncode == 0 and probe.stdout.strip() == b"1"
    except (OSError, subprocess.TimeoutExpired):
        return False


_UPLOAD_DIGESTS = OrderedDict()
_UPLOAD_DIGESTS_LOCK = threading.Lock()


def _upload_part_identity(path):
    try:
        st = os.lstat(path)
        return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
    except OSError:
        return None


def resumable_upload_digest(part_path):
    identity = _upload_part_identity(part_path)
    with _UPLOAD_DIGESTS_LOCK:
        cached = _UPLOAD_DIGESTS.get(part_path)
        return cached[2] if cached and cached[0] == identity else None


def append_resumable_upload(stream, part_path, offset):
    binary = _find_nas_hasher_bin()
    args = [binary, "append-upload-stdin", part_path, str(offset)]
    identity = _upload_part_identity(part_path)
    with _UPLOAD_DIGESTS_LOCK:
        cached = _UPLOAD_DIGESTS.pop(part_path, None)
    if cached and cached[0] == identity:
        args.extend((json.dumps(cached[1], separators=(",", ":")), json.dumps(identity)))
    proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL)
    written = 0
    try:
        while True:
            chunk = stream.read(256 * 1024)
            if not chunk:
                break
            proc.stdin.write(chunk)
            written += len(chunk)
        proc.stdin.close()
        output = proc.stdout.read(2048)
        if proc.wait() != 0:
            raise OSError("Rust upload writer failed")
        result = json.loads(output.decode("ascii"))
        if result["written"] != written:
            raise OSError("Rust upload writer returned incorrect byte count")
        identity = _upload_part_identity(part_path)
        if (identity and list(identity) == result.get("identity") and identity[2] == offset + written and
                result.get("state") is not None and result.get("sha256")):
            with _UPLOAD_DIGESTS_LOCK:
                _UPLOAD_DIGESTS[part_path] = (identity, result["state"], result["sha256"])
                if len(_UPLOAD_DIGESTS) > 256:
                    _UPLOAD_DIGESTS.popitem(last=False)
        return written
    except BaseException:
        if proc.poll() is None:
            proc.kill()
        proc.wait()
        # The upload lock is held by the caller until rollback finishes.
        if os.path.isfile(part_path) and not os.path.islink(part_path):
            with open(part_path, "r+b") as part:
                part.truncate(offset)
                part.flush()
                os.fsync(part.fileno())
        raise
    finally:
        try:
            proc.stdin.close()
        except OSError:
            pass
        proc.stdout.close()


def compute_duplicate_sha256_fd(fd):
    """Hash the already-open, leased descriptor without reopening its path."""
    bin_path = _find_nas_hasher_bin()
    if not bin_path:
        raise OSError("Rust nas_hasher binary is unavailable")
    proc = subprocess.run([bin_path, "sha256-stdin"], stdin=fd,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    digest = proc.stdout.decode("ascii", errors="ignore").strip()
    if proc.returncode != 0 or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
        raise OSError("Rust nas_hasher could not verify SHA-256")
    return digest


def find_duplicates(root_dir, min_size=1024, workers=4, limit=500, progress_cb=None,
                    cache_in=None, cache_out=None, catalogue_manifest=None):
    """
    Quét tệp trùng lặp 3 tầng đa luồng bằng Rust rayon (Size -> Partial 64KB đầu+cuối -> Full SHA-256).
    Ưu tiên chạy binary Rust độc lập (`nas_hasher find-duplicates`) đọc progress JSON qua stderr
    để cách ly tuyệt đối khỏi Python/ctypes/libffi (chống SIGBUS trên ARM64 và hỗ trợ hủy tức thì bằng terminate).
    """
    if not root_dir or not os.path.isdir(root_dir):
        return None
    bin_path = _find_nas_hasher_bin()
    if bin_path:
        cmd = [
            bin_path,
            "find-duplicates-catalogue" if catalogue_manifest is not None else "find-duplicates",
            str(root_dir),
            str(int(max(0, min_size))),
            str(int(max(1, min(4, workers)))),
            str(int(max(0, limit))),
            str(cache_in or ""),
            str(cache_out or ""),
        ]
        if catalogue_manifest is not None:
            cmd.append(str(catalogue_manifest))
        proc = None
        try:
            proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            stdout_chunks = []

            def _drain_stdout():
                try:
                    data = proc.stdout.read()
                    if data:
                        stdout_chunks.append(data)
                except Exception:
                    pass

            t_out = threading.Thread(target=_drain_stdout, daemon=True)
            t_out.start()

            cancelled = False
            while True:
                raw_line = proc.stderr.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="ignore").strip()
                if line.startswith("PROGRESS:") and progress_cb is not None:
                    try:
                        ev = json.loads(line[9:])
                        should_stop = progress_cb(
                            int(ev.get("stage", 1)),
                            int(ev.get("done", 0)),
                            int(ev.get("total", 0)),
                            int(ev.get("extra", 0)),
                            str(ev.get("file", "") or ""),
                        )
                        if should_stop:
                            cancelled = True
                            try:
                                proc.terminate()
                            except Exception:
                                pass
                            break
                    except Exception:
                        pass

            if cancelled:
                try:
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except OSError:
                        pass
                    proc.wait()
                t_out.join()
                return None

            proc.wait()
            t_out.join(timeout=5)
            if proc.returncode != 0:
                log.warning("Rust nas_hasher find-duplicates exited with code %s", proc.returncode)
                return None
            raw_json = b"".join(stdout_chunks).decode("utf-8", errors="ignore").strip()
            if not raw_json:
                return None
            return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust nas_hasher subprocess find_duplicates failed: %s", e)
            if proc is not None and proc.poll() is None:
                try:
                    proc.kill()
                except OSError:
                    pass
                proc.wait()
            return None

    return None


def parse_mp4_header(filepath):
    """
    Đọc trực tiếp header MP4/MOV/M4V (moov/mvhd/tkhd/stsd) bằng Rust C-ABI, không cần fork ffprobe.
    Trả về dict Mp4HeaderInfo nếu thành công, hoặc None nếu không hỗ trợ/lỗi.
    """
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_parse_mp4_json"):
        return None
    if not filepath or not os.path.isfile(filepath):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_parse_mp4_json(str(filepath).encode("utf-8"))
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust parse_mp4_header failed: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def compute_storage_summary(db_path):
    """
    Tính thống kê lưu trữ (by_type, largest top 10, total_files/bytes/dirs) trong 1 lượt quét Rust.
    Trả về dict nếu thành công, hoặc None để caller fallback về Python UDF.
    """
    if not db_path or not os.path.isfile(db_path):
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "storage_summary",
        "db_path": str(db_path),
    })
    return rpc_res


def generate_image_thumbnail(src_path, dst_path, max_size=320, quality=82):
    """
    Tạo thumbnail JPEG bằng Rust + ARM64 NEON SIMD (fast_image_resize + zune-jpeg).
    Trả về True nếu thành công, False để caller fallback về Pillow.
    """
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_generate_thumb"):
        return False
    if not src_path or not dst_path or not os.path.isfile(src_path):
        return False
    try:
        ret = _RUST_LIB.nas_hasher_generate_thumb(
            str(src_path).encode("utf-8"),
            str(dst_path).encode("utf-8"),
            int(max_size),
            int(quality)
        )
        return ret == 0
    except Exception as e:
        log.warning("Rust generate_image_thumbnail failed, fallback to Pillow: %s", e)
        return False


def compute_frame_brightness(img_path):
    """
    Tính độ sáng trung bình (0.0..255.0) của ảnh JPEG/PNG bằng Rust C-ABI.
    Trả về float nếu thành công, None để caller fallback về Pillow.
    """
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_frame_brightness"):
        return None
    if not img_path or not os.path.isfile(img_path):
        return None
    try:
        val = float(_RUST_LIB.nas_hasher_frame_brightness(str(img_path).encode("utf-8")))
        if val >= 0.0:
            return val
    except Exception as e:
        log.warning("Rust compute_frame_brightness failed, fallback to Pillow: %s", e)
    return None


def prepare_index_directory_scan(path, parent):
    _, result = _call_indexer_rpc({
        "op": "prepare_directory_scan", "root": path, "after_path": parent,
    })
    return result if isinstance(result, dict) else None


def reconcile_index_directory(db_path, root, parent, generation, saved_stamp, stamp,
                              complete, entries, children, now, scan_path=None):
    _, response = _call_indexer_rpc({
        "op": "reconcile_directory", "db_path": db_path, "root": root,
        "after_path": parent, "directory_update": {
            "generation": generation, "saved_stamp": saved_stamp, "stamp": stamp,
            "complete": complete, "entries": entries, "children": children, "now": now,
            "cached_scan": scan_path is not None, "scan_path": scan_path or "",
        },
    })
    if not isinstance(response, dict):
        return None
    if response.get("error"):
        raise OSError(response["error"])
    return response["applied"]


def scan_directory_entries(dir_path, rel_prefix=""):
    """
    Quét 1 thư mục bằng Rust C-ABI (`read_dir` + `lstat` + `remove_diacritics` + MIME O(1)).
    Ưu tiên gọi trực tiếp C-ABI zero-GIL trong tiến trình (không chạm SQLite, không kẹt khóa RPC batch);
    chỉ fallback sang `nas_indexer rpc` khi chưa nạp được thư viện chia sẻ.
    """
    if not dir_path or not os.path.isdir(dir_path):
        return None
    if _init_indexer_lib() and hasattr(_INDEXER_LIB, "nas_indexer_scan_dir_json"):
        ptr = None
        try:
            ptr = _INDEXER_LIB.nas_indexer_scan_dir_json(
                str(dir_path).encode("utf-8"),
                str(rel_prefix or "").encode("utf-8")
            )
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust scan_directory_entries C-ABI failed, fallback to RPC: %s", e)
        finally:
            if ptr and hasattr(_INDEXER_LIB, "nas_indexer_free_string"):
                try:
                    _INDEXER_LIB.nas_indexer_free_string(ptr)
                except Exception:
                    pass
    handled, result = _call_indexer_rpc({
        "op": "scan_directory", "root": dir_path, "after_path": rel_prefix,
    })
    if handled:
        return result if isinstance(result, dict) else None
    return None


def query_recent_media(db_path, kind, scope="", limit=100):
    """
    Truy vấn media gần nhất bằng Rust (trực tiếp trên index mtime DESC, dừng sớm tại limit).
    Trả về list dict items hoặc None để caller fallback về SQLite Python.
    """
    if not db_path or not os.path.isfile(db_path):
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "recent_media",
        "db_path": str(db_path),
        "kind": str(kind),
        "scope": str(scope or ""),
        "limit": int(limit),
    })
    return rpc_res


def query_photos_timeline(db_path, start_ms=-1, end_ms=-1, limit=500, offset=0):
    """
    Truy vấn Timeline ảnh 1 lượt quét duy nhất bằng Rust (vừa đếm total vừa phân trang).
    Trả về dict {"total": int, "items": [...]} hoặc None để caller fallback về SQLite Python.
    """
    if not db_path or not os.path.isfile(db_path):
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "photos_timeline",
        "db_path": str(db_path),
        "start_ms": int(start_ms),
        "end_ms": int(end_ms),
        "limit": int(limit),
        "offset": int(offset),
    })
    return rpc_res


def _python_ahash(filepath):
    """Fallback Python tính aHash 64-bit bằng Pillow nếu vắng Rust."""
    try:
        from PIL import Image
        with Image.open(filepath) as img:
            small = img.convert("L").resize((8, 8), Image.BILINEAR)
            if hasattr(small, "get_flattened_data"):
                pixels = list(small.get_flattened_data())
            else:
                pixels = list(small.getdata())
            if not pixels or len(pixels) != 64:
                return None
            avg = sum(pixels) / 64.0
            val = 0
            for i, p in enumerate(pixels):
                if p >= avg:
                    val |= (1 << (63 - i))
            return "{:016x}".format(val)
    except Exception:
        return None


def compute_image_ahash(filepath):
    """
    Tính perceptual aHash 64-bit (16 ký tự hex) cho 1 ảnh.
    Khớp 100% với ImageFingerprint của app Android.
    Ưu tiên Rust C-ABI (NEON SIMD Bilinear), tự động fallback về Pillow.
    """
    if not filepath or not os.path.isfile(filepath):
        return None
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_ahash"):
        try:
            buf = ctypes.create_string_buffer(32)
            rc = _RUST_LIB.nas_hasher_ahash(str(filepath).encode("utf-8"), buf)
            if rc == 0:
                val = buf.value.decode("ascii", errors="ignore").strip().lower()
                if len(val) == 16:
                    return val
        except Exception as e:
            log.warning("Rust nas_hasher_ahash error for %s: %s", filepath, e)
    return _python_ahash(filepath)


def compute_batch_ahash(filepaths, workers=4):
    """
    Tính aHash hàng loạt cho danh sách file ảnh bằng Rust Rayon đa luồng.
    Trả về dict {filepath: ahash_hex or None}.
    """
    if not filepaths:
        return {}
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_batch_ahash_json"):
        ptr = None
        try:
            paths_json = json.dumps(list(filepaths)).encode("utf-8")
            ptr = _RUST_LIB.nas_hasher_batch_ahash_json(paths_json, int(workers))
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust batch ahash failed, fallback to sequential: %s", e)
        finally:
            if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
                try:
                    _RUST_LIB.nas_hasher_free_string(ptr)
                except Exception:
                    pass

    # Fallback tuần tự nếu Rust không khả dụng
    results = {}
    for p in filepaths:
        results[p] = compute_image_ahash(p)
    return results


def ahash_hamming_distance(hash1, hash2):
    """Tính khoảng cách Hamming (0..64) giữa 2 chuỗi aHash 16 ký tự hex."""
    if not hash1 or not hash2 or len(hash1) != 16 or len(hash2) != 16:
        return 64
    try:
        h1 = int(hash1, 16)
        h2 = int(hash2, 16)
        return bin(h1 ^ h2).count("1")
    except Exception:
        return 64


def _python_exif(filepath):
    """Fallback Python đọc EXIF cơ bản bằng Pillow nếu vắng Rust."""
    try:
        from PIL import Image
        with Image.open(filepath) as img:
            ex = getattr(img, "_getexif", None)
            if not ex:
                return None
            data = ex()
            if not data:
                return None
            dt = str(data.get(0x9003) or data.get(0x0132) or "")
            make = str(data.get(0x010f) or "").strip()
            model = str(data.get(0x0110) or "").strip()
            res = {}
            if dt and len(dt) >= 19:
                normalized = dt[:10].replace(":", "-") + dt[10:19]
                res["date_taken"] = normalized
            if make:
                res["camera_make"] = make
            if model:
                res["camera_model"] = model
            return res if res else None
    except Exception:
        return None


def read_image_exif(filepath):
    """
    Trích xuất siêu dữ liệu EXIF (ngày chụp, máy ảnh, GPS) của ảnh.
    Ưu tiên Rust C-ABI (kamadak-exif, chỉ đọc vài KB đầu file, không giải mã pixel).
    Tự động fallback về Pillow nếu có sự cố.
    """
    if not filepath or not os.path.isfile(filepath):
        return None
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_read_exif_json"):
        ptr = None
        try:
            ptr = _RUST_LIB.nas_hasher_read_exif_json(str(filepath).encode("utf-8"))
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust nas_hasher_read_exif_json error for %s: %s", filepath, e)
        finally:
            if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
                try:
                    _RUST_LIB.nas_hasher_free_string(ptr)
                except Exception:
                    pass
    return _python_exif(filepath)


def read_batch_exif(filepaths, workers=4):
    """
    Trích xuất EXIF hàng loạt cho danh sách file ảnh bằng Rust Rayon đa luồng.
    Trả về dict {filepath: ExifMetadata or None}.
    """
    if not filepaths:
        return {}
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_read_batch_exif_json"):
        ptr = None
        try:
            paths_json = json.dumps(list(filepaths)).encode("utf-8")
            ptr = _RUST_LIB.nas_hasher_read_batch_exif_json(paths_json, int(workers))
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust batch exif failed, fallback to sequential: %s", e)
        finally:
            if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
                try:
                    _RUST_LIB.nas_hasher_free_string(ptr)
                except Exception:
                    pass

    results = {}
    for p in filepaths:
        results[p] = read_image_exif(p)
    return results


def extract_zip_safe_rust(archive_path, dest_dir, progress=None):
    """
    Giải nén file ZIP bằng Rust C-ABI với bảo vệ an toàn chống Zip-Slip và Symlink traversal.
    Trả về số file đã giải nén (int) hoặc None nếu cần fallback về Python.
    """
    if not archive_path or not os.path.isfile(archive_path) or not dest_dir:
        return None
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_extract_zip_json"):
        extractor = _RUST_LIB.nas_hasher_extract_zip_json
        callback_args = ()
        if progress is not None:
            extractor = getattr(_RUST_LIB, "nas_hasher_extract_zip_progress_json", None)
            if extractor is None:
                return None
            callback_type = ctypes.CFUNCTYPE(None, ctypes.c_uint64)
            extractor.argtypes = [ctypes.c_char_p, ctypes.c_char_p, callback_type]
            extractor.restype = ctypes.c_void_p
            callback_args = (callback_type(progress),)
        ptr = None
        try:
            ptr = extractor(
                str(archive_path).encode("utf-8"),
                str(dest_dir).encode("utf-8"), *callback_args
            )
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                data = json.loads(raw_json)
                return int(data.get("files_extracted", 0))
        except Exception as e:
            if progress is not None:
                raise
            log.warning("Rust extract_zip failed, fallback to python: %s", e)
        finally:
            if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
                try:
                    _RUST_LIB.nas_hasher_free_string(ptr)
                except Exception:
                    pass
        if progress is not None:
            raise ValueError("Không thể giải nén ZIP. Kiểm tra tệp, dung lượng trống và quyền ghi trên NAS.")
    return None


def create_zip_from_dir_rust(src_dir, dst_zip):
    """
    Nén một thư mục thành file ZIP bằng Rust C-ABI (Deflate compression).
    Trả về dict {"files_compressed": N, "total_bytes": B, "zip_size": Z} hoặc None.
    """
    if not src_dir or not os.path.isdir(src_dir) or not dst_zip:
        return None
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_create_zip_json"):
        ptr = None
        try:
            ptr = _RUST_LIB.nas_hasher_create_zip_json(
                str(src_dir).encode("utf-8"),
                str(dst_zip).encode("utf-8")
            )
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust create_zip failed: %s", e)
        finally:
            if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
                try:
                    _RUST_LIB.nas_hasher_free_string(ptr)
                except Exception:
                    pass
    return None


_FAST_COPY_PROGRESS_CB_TYPE = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint64)


def smart_organize_scan_rust(db_path, expected_root, filter_mode=0, now_secs=0.0, freshness_secs=300.0, tz_offset_secs=0):
    """
    Quét phân nhóm Smart Organize (YYYY/MM) 1 lượt zero-copy trên SQLite `file_index` bằng Rust.
    Trả về dict {"success": True/False, ...} hoặc None để fallback về Python.
    """
    if not db_path or not os.path.isfile(db_path) or not expected_root:
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "smart_organize",
        "db_path": str(db_path),
        "expected_root": str(expected_root),
        "filter_mode": int(filter_mode),
        "now_secs": float(now_secs),
        "freshness_secs": float(freshness_secs),
        "tz_offset_secs": int(tz_offset_secs),
    })
    return rpc_res


def find_similar_fingerprints_rust(db_path, exclude_path, target_hash, threshold=5, limit=50):
    """
    Tìm ảnh tương đồng theo khoảng cách Hamming trên `image_fingerprints` bằng Rust (ARM64 NEON VCNT).
    Trả về list dict matches hoặc None để fallback về Python.
    """
    if not db_path or not os.path.isfile(db_path) or not target_hash or len(target_hash) != 16:
        return None
    _, rpc_res = _call_indexer_rpc({
        "op": "find_similar",
        "db_path": str(db_path),
        "exclude_path": str(exclude_path or ""),
        "target_hash": str(target_hash),
        "threshold": int(threshold),
        "limit": int(limit),
    })
    return rpc_res


def merge_ts_segments_rust(segments_dir, total, out_path):
    """
    Nối các file segment quay màn hình `part_000000.ts`.. thành 1 file `.ts` bằng Rust
    (dùng kernel zero-copy `copy_file_range` trên Linux 5.7+, fallback buffer 512KB).
    Trả về dict {"segments_merged", "total_bytes", "used_zero_copy"} hoặc None.
    """
    if not segments_dir or not os.path.isdir(segments_dir) or not out_path or int(total) < 0:
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_merge_ts_segments_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_merge_ts_segments_json(
            str(segments_dir).encode("utf-8"),
            int(total),
            str(out_path).encode("utf-8"),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust merge_ts_segments failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def fast_copy_file_rust(src, dst, compute_sha256=False, progress_cb=None):
    """
    Sao chép tệp siêu tốc cho USB Import bằng Rust (kernel `copy_file_range` zero-copy hoặc buffer 512KB + SHA-256).
    `progress_cb(bytes_copied)` trả về 0 để tiếp tục hoặc != 0 để hủy ngay.
    Trả về dict {"bytes_copied", "sha256", "used_zero_copy", "cancelled"} hoặc None để fallback Python.
    """
    if not src or not os.path.isfile(src) or not dst:
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_fast_copy_file_json"):
        return None
    ptr = None
    c_cb = None
    try:
        if progress_cb is not None:
            def _wrapped_cb(copied_bytes):
                try:
                    return 1 if progress_cb(int(copied_bytes)) else 0
                except Exception:
                    return 0
            c_cb = _FAST_COPY_PROGRESS_CB_TYPE(_wrapped_cb)
            cb_ptr = ctypes.cast(c_cb, ctypes.c_void_p)
        else:
            cb_ptr = ctypes.c_void_p(0)
        ptr = _RUST_LIB.nas_hasher_fast_copy_file_json(
            str(src).encode("utf-8"),
            str(dst).encode("utf-8"),
            1 if compute_sha256 else 0,
            cb_ptr,
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust fast_copy_file failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def scan_photo_tags_rust(db_path, expected_root, ai_tags_json_path="", now_secs=0.0, freshness_secs=300.0, generated_at=""):
    """
    Quét và phân loại ảnh streaming trong Rust (`nas_indexer`), ghi thẳng `ai_image_tags`
    + `ai_tags.json` không nạp 400k tuples vào Python heap.
    """
    if not db_path or not os.path.isfile(db_path) or not expected_root:
        return None
    bin_path = _find_indexer_binary()
    if bin_path:
        try:
            proc = subprocess.run(
                [
                    bin_path,
                    "scan-photo-tags",
                    str(db_path),
                    str(expected_root),
                    str(ai_tags_json_path or ""),
                    str(float(now_secs)),
                    str(float(freshness_secs)),
                    str(generated_at or ""),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            if proc.returncode != 0:
                return None
            raw_json = (proc.stdout or b"").decode("utf-8", errors="ignore").strip()
            return json.loads(raw_json) if raw_json else None
        except Exception as e:
            log.warning("Rust nas_indexer scan-photo-tags subprocess failed: %s", e)
            return None
    return None


def extract_tar_safe_rust(archive_path, dest_dir):
    """
    Giải nén `.tar` / `.tar.gz` / `.tgz` bằng Rust C-ABI chống Tar-Slip, Symlink & Hardlink.
    Trả về dict {"ok": True, "files_extracted": N} hoặc {"ok": False, "error": "..."} hoặc None.
    """
    if not archive_path or not os.path.isfile(archive_path) or not dest_dir:
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_extract_tar_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_extract_tar_json(
            str(archive_path).encode("utf-8"),
            str(dest_dir).encode("utf-8"),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust extract_tar failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def extract_tar_batch_safe_rust(archive_path, dest_dir):
    """
    Giải nén TAR batch và tính SHA-256 song song zero-overhead cho AutoBackup.
    Trả về dict {"ok": True, "files_extracted": N, "bytes_extracted": B, "items": [{"path": ..., "size": ..., "sha256": ...}]}
    hoặc {"ok": False, "error": "..."} hoặc None.
    """
    if not archive_path or not os.path.isfile(archive_path) or not dest_dir:
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_extract_tar_batch_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_extract_tar_batch_json(
            str(archive_path).encode("utf-8"),
            str(dest_dir).encode("utf-8"),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust extract_tar_batch failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def clean_empty_and_temp_tree_rust(root, max_entries, max_seconds, min_age_seconds,
                                   clean_broken_flv, clean_temp_dirs):
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_free_string"):
        return None
    clean = getattr(_RUST_LIB, "nas_hasher_clean_temp_tree_json", None)
    if clean is None:
        return None
    ptr = None
    try:
        ptr = clean(root.encode("utf-8"), int(max_entries), float(max_seconds),
                    float(min_age_seconds), int(clean_broken_flv), int(clean_temp_dirs))
        result = json.loads(ctypes.string_at(ptr).decode("utf-8")) if ptr else None
        if isinstance(result, dict):
            return tuple(int(result[key]) for key in (
                "deleted_files", "deleted_dirs", "deleted_broken_flv"))
    except (ValueError, TypeError, KeyError, OSError) as exc:
        log.warning("Rust temporary-file sweep failed: %s", exc)
    finally:
        if ptr:
            _RUST_LIB.nas_hasher_free_string(ptr)
    return None


def build_usb_import_plan_rust(src_root, temporary_plan, cancel):
    binary = _find_nas_hasher_bin()
    if not binary:
        return None
    if cancel.is_set():
        raise InterruptedError("USB import cancelled")
    try:
        proc = subprocess.Popen([binary, "usb-plan", src_root, temporary_plan],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL)
    except OSError:
        return None
    try:
        while True:
            if cancel.is_set():
                raise InterruptedError("USB import cancelled")
            try:
                output, _ = proc.communicate(timeout=0.5)
                break
            except subprocess.TimeoutExpired:
                continue
        if cancel.is_set():
            raise InterruptedError("USB import cancelled")
        if proc.returncode == 0 and os.path.isfile(temporary_plan):
            try:
                result = json.loads(output.decode("utf-8"))
                return int(result["files_total"]), int(result["bytes_total"])
            except (ValueError, TypeError, KeyError):
                pass
        return None
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()


def extract_tiktok_live_urls_rust(html, room_id, html_cap):
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_free_string"):
        return None
    read_urls = getattr(_RUST_LIB, "nas_hasher_extract_tiktok_urls_json", None)
    if read_urls is None:
        return None
    ptr = None
    try:
        ptr = read_urls(html.encode("utf-8"), str(room_id).encode("utf-8"), html_cap)
        urls = json.loads(ctypes.string_at(ptr).decode("utf-8")) if ptr else None
        if (isinstance(urls, list) and urls and
                all(isinstance(url, str) and url.startswith("https://") for url in urls)):
            return urls
    except (ValueError, TypeError, OSError) as exc:
        log.warning("Rust TikTok stream parsing failed: %s", exc)
    finally:
        if ptr:
            _RUST_LIB.nas_hasher_free_string(ptr)
    return None


def parse_tiktok_live_room_rust(html):
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_free_string"):
        return None
    read_room = getattr(_RUST_LIB, "nas_hasher_parse_tiktok_room_json", None)
    if read_room is None:
        return None
    ptr = None
    try:
        ptr = read_room(html.encode("utf-8"))
        room = json.loads(ctypes.string_at(ptr).decode("utf-8")) if ptr else None
        if room and room["room_id"] and room["status"] in (1, 2, 3, 4):
            return room["is_live"], room["room_id"], room["status"], room["detail"]
    except (ValueError, TypeError, KeyError, OSError) as exc:
        log.warning("Rust TikTok room parsing failed: %s", exc)
    finally:
        if ptr:
            _RUST_LIB.nas_hasher_free_string(ptr)
    return None


def check_thumbs_exists_batch_rust(root, thumb_dir, minimum_size, paths, workers):
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_free_string"):
        return None
    check = getattr(_RUST_LIB, "nas_hasher_check_thumbs_exists_json", None)
    if check is None:
        return None
    ptr = None
    try:
        ptr = check(root.encode("utf-8"), thumb_dir.encode("utf-8"), minimum_size,
                    json.dumps(paths, ensure_ascii=False).encode("utf-8"), workers)
        return json.loads(ctypes.string_at(ptr).decode("utf-8")) if ptr else None
    except (ValueError, TypeError, OSError) as exc:
        log.warning("Rust thumbnail batch check failed: %s", exc)
        return None
    finally:
        if ptr:
            _RUST_LIB.nas_hasher_free_string(ptr)


def parse_media_header(filepath):
    """
    Phân tích header đa định dạng (MP4/MOV/M4V + MKV/WebM EBML + FLV) bằng Rust không fork `ffprobe`.
    Trả về dict {"valid", "container", "duration_secs", "video_codec", "audio_codec", "has_moov"} hoặc None.
    """
    if not filepath or not os.path.isfile(filepath):
        return None
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_parse_media_header_json"):
        ptr = None
        try:
            ptr = _RUST_LIB.nas_hasher_parse_media_header_json(str(filepath).encode("utf-8"))
            if ptr:
                raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
                return json.loads(raw_json)
        except Exception as e:
            log.warning("Rust parse_media_header failed: %s", e)
        finally:
            if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
                try:
                    _RUST_LIB.nas_hasher_free_string(ptr)
                except Exception:
                    pass
    if str(filepath).lower().endswith((".mp4", ".m4v", ".mov")):
        return parse_mp4_header(filepath)
    return None


def dir_usage_rust(path, max_files=8000, max_seconds=1.5):
    """
    Tính nhanh dung lượng thư mục bằng Rust `walkdir` (zero-GIL, dừng sớm theo max_files/max_seconds).
    Trả về tuple (total_bytes, file_count, partial_bool) hoặc None để fallback Python.
    """
    if not path or not os.path.exists(path):
        return (0, 0, False)
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_dir_usage_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_dir_usage_json(
            str(path).encode("utf-8"),
            int(max(0, max_files)),
            float(max(0.05, max_seconds)),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        data = json.loads(raw_json)
        return (int(data.get("total", 0)), int(data.get("count", 0)), bool(data.get("partial", False)))
    except Exception as e:
        log.warning("Rust dir_usage failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def scan_broken_mp4_candidates_rust(scan_dir, workers=4):
    """
    Quét thư mục song song bằng Rust `walkdir` + `rayon` + `mp4_parser` tìm các file `.mp4` nghi ngờ hỏng.
    Trả về dict {"total_scanned": N, "suspect_files": [...]} hoặc None để fallback Python.
    """
    if not scan_dir or not os.path.isdir(scan_dir):
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_scan_broken_mp4_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_scan_broken_mp4_json(
            str(scan_dir).encode("utf-8"),
            int(max(1, min(4, workers))),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw_json)
    except Exception as e:
        log.warning("Rust scan_broken_mp4 failed, fallback to python: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass







_CATALOGUE_PASS_CAP_CACHE = {}
_USB_SESSION_CAP_CACHE = {}


def count_media_up_to_rust(db_path, after_path):
    """Đếm nhanh số tệp media có path <= after_path qua `nas_indexer rpc`."""
    if not db_path or not os.path.isfile(db_path):
        return None
    _, cnt = _call_indexer_rpc({
        "op": "media_count_up_to",
        "db_path": str(db_path),
        "after_path": str(after_path or ""),
    })
    return int(cnt) if isinstance(cnt, int) else None


def catalogue_pass_available():
    bin_path = _find_indexer_binary()
    if not bin_path:
        return False
    try:
        mtime = os.path.getmtime(bin_path)
    except OSError:
        return False
    cached = _CATALOGUE_PASS_CAP_CACHE.get(bin_path)
    if cached and cached[0] == mtime:
        return cached[1]
    ok = False
    try:
        proc = subprocess.run(
            [bin_path, "catalogue-pass-capability"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=2
        )
        ok = (proc.returncode == 0 and (proc.stdout or b"").strip() == b"1")
    except Exception:
        ok = False
    _CATALOGUE_PASS_CAP_CACHE[bin_path] = (mtime, ok)
    return ok


def run_catalogue_pass_rust(db_path, root, storage_boundary="", owner="", token="",
                            lease_seconds=3600, gate_cb=None):
    """
    Điều phối trọn 1 lượt quét, kiểm tra symlink/boundary, đối chiếu SQLite và checkpoint lease
    cho Catalogue tệp trong tiến trình `nas_indexer catalogue-pass` cô lập.
    Trả về dict kết quả hoặc None nếu binary chưa hỗ trợ để fallback về Python.
    """
    bin_path = _find_indexer_binary()
    if not bin_path or not catalogue_pass_available():
        return None
    if not root or not os.path.isdir(root):
        raise ValueError("Invalid WebDAV index root")

    req_payload = {
        "db_path": str(db_path),
        "root": str(root),
        "storage_boundary": str(storage_boundary or ""),
        "owner": str(owner or ""),
        "token": str(token or ""),
        "lease_seconds": int(lease_seconds),
    }
    proc = subprocess.Popen(
        [bin_path, "catalogue-pass"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE
    )
    result_data = None
    try:
        init_bytes = (json.dumps(req_payload, ensure_ascii=False) + "\n").encode("utf-8")
        proc.stdin.write(init_bytes)
        proc.stdin.flush()

        while True:
            raw_line = proc.stdout.readline()
            if not raw_line:
                break
            line_str = raw_line.decode("utf-8", errors="ignore").strip()
            if not line_str:
                continue
            msg = json.loads(line_str)
            ev = msg.get("event")
            if ev == "gate":
                allowed = bool(gate_cb()) if callable(gate_cb) else True
                reply = ("%d %.6f\n" % (1 if allowed else 0, time.time())).encode("ascii")
                proc.stdin.write(reply)
                proc.stdin.flush()
            elif ev == "result":
                result_data = msg.get("data")
                break

        stderr_bytes = proc.stderr.read() or b""
        rc = proc.wait()
        if rc != 0:
            err_text = stderr_bytes.decode("utf-8", errors="ignore").strip()
            if "index_work_lease_lost" in err_text:
                raise RuntimeError("index_work_lease_lost")
            if "Invalid WebDAV index root" in err_text:
                raise ValueError("Invalid WebDAV index root")
            log.warning("Rust catalogue-pass exited with code %s: %s", rc, err_text)
            return None
        return result_data if isinstance(result_data, dict) else None
    finally:
        for s_name in ("stdin", "stdout", "stderr"):
            st = getattr(proc, s_name, None)
            if st is not None:
                try:
                    st.close()
                except Exception:
                    pass
        if proc.poll() is None:
            try:
                proc.kill()
                proc.wait()
            except Exception:
                pass


def usb_session_available():
    bin_path = _find_nas_hasher_bin()
    if not bin_path:
        return False
    try:
        mtime = os.path.getmtime(bin_path)
    except OSError:
        return False
    cached = _USB_SESSION_CAP_CACHE.get(bin_path)
    if cached and cached[0] == mtime:
        return cached[1]
    ok = False
    try:
        proc = subprocess.run(
            [bin_path, "usb-session-capability"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=2
        )
        ok = (proc.returncode == 0 and (proc.stdout or b"").strip() == b"1")
    except Exception:
        ok = False
    _USB_SESSION_CAP_CACHE[bin_path] = (mtime, ok)
    return ok


def run_usb_import_session_rust(config_dict, cancel_event, on_event_cb=None):
    """
    Chạy trọn phiên USB Import (copy nguyên tử + SHA-256 + xử lý trùng tên + retry + manifest)
    trong 1 tiến trình `nas_hasher usb-session` duy nhất, loại bỏ toàn bộ fork/exec từng file.
    """
    bin_path = _find_nas_hasher_bin()
    if not bin_path or not usb_session_available():
        return None

    fd, cfg_path = tempfile.mkstemp(prefix=".nas-usb-session-", suffix=".json")
    try:
        with os.fdopen(fd, "w") as f_cfg:
            f_cfg.write(json.dumps(config_dict, ensure_ascii=False))
    except Exception:
        try:
            os.remove(cfg_path)
        except OSError:
            pass
        return None

    proc = None
    stop_watch = threading.Event()
    done_payload = None
    saw_any_event = False
    try:
        proc = subprocess.Popen(
            [bin_path, "usb-session", cfg_path],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE
        )

        def _cancel_watcher():
            while not stop_watch.is_set():
                if cancel_event is not None and cancel_event.is_set():
                    try:
                        if proc.stdin:
                            proc.stdin.write(b"cancel\n")
                            proc.stdin.flush()
                            proc.stdin.close()
                    except Exception:
                        pass
                    break
                stop_watch.wait(0.2)

        wt = threading.Thread(target=_cancel_watcher, daemon=True)
        wt.start()

        while True:
            raw_line = proc.stdout.readline()
            if not raw_line:
                break
            line_str = raw_line.decode("utf-8", errors="ignore").strip()
            if not line_str:
                continue
            ev_obj = json.loads(line_str)
            saw_any_event = True
            if callable(on_event_cb):
                on_event_cb(ev_obj)
            if ev_obj.get("ev") == "done":
                done_payload = ev_obj
                break

        stop_watch.set()
        stderr_bytes = proc.stderr.read() or b""
        rc = proc.wait()
        if rc != 0 and done_payload is None:
            err_msg = stderr_bytes.decode("utf-8", errors="ignore").strip()
            log.warning("Rust usb-session failed (rc=%s): %s", rc, err_msg)
            if not saw_any_event:
                return None
            raise IOError(err_msg or "Rust USB session worker failed")
        return done_payload
    finally:
        stop_watch.set()
        if proc is not None:
            for s_name in ("stdin", "stdout", "stderr"):
                st = getattr(proc, s_name, None)
                if st is not None:
                    try:
                        st.close()
                    except Exception:
                        pass
            if proc.poll() is None:
                try:
                    proc.kill()
                    proc.wait()
                except Exception:
                    pass
        try:
            if os.path.exists(cfg_path):
                os.remove(cfg_path)
        except OSError:
            pass


def publish_image_thumb_rust(src_path, dst_path, max_size=320, quality=80):
    """
    Tạo và xuất bản nguyên tử thumbnail ảnh bằng Rust C-ABI:
    kiểm tra magic bytes HEIF/HEIC, resize ARM64 NEON, gắn xattr `user.nas_source_version`,
    xác minh lại phiên bản tệp nguồn và rename nguyên tử.
    """
    if not src_path or not dst_path:
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_publish_image_thumb_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_publish_image_thumb_json(
            str(src_path).encode("utf-8"),
            str(dst_path).encode("utf-8"),
            int(max_size),
            int(quality),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        res = json.loads(raw_json)
        return res if isinstance(res, dict) else None
    except Exception as e:
        log.warning("Rust publish_image_thumb failed: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


_PY_BLOCK_IDLE_LOCK = threading.Lock()
_PY_BLOCK_IDLE_STATE = {}


def _normalize_block_dev_py(target_block_dev):
    base = os.path.basename(str(target_block_dev or "/dev/sda").strip() or "sda")
    if base.startswith(("nvme", "mmcblk")):
        idx = base.rfind("p")
        if idx > 0 and base[idx + 1:].isdigit():
            return base[:idx]
        return base
    stripped = base.rstrip("0123456789")
    return stripped or base


def get_hdd_idle_seconds_rust(target_block_dev="/dev/sda"):
    """
    Trả về số giây ổ cứng không phát sinh sector read/write nào dựa trên
    `/sys/class/block/<dev>/stat` (chỉ đọc kernel counter trong RAM, KHÔNG spin-up HDD).
    """
    if _init_rust_bridge() and hasattr(_RUST_LIB, "nas_hasher_hdd_idle_seconds"):
        try:
            dev_bytes = str(target_block_dev or "/dev/sda").encode("utf-8")
            return int(_RUST_LIB.nas_hasher_hdd_idle_seconds(dev_bytes))
        except Exception:
            pass
    dev = _normalize_block_dev_py(target_block_dev)
    stat_path = "/sys/class/block/%s/stat" % dev
    try:
        if not os.path.exists(stat_path):
            return 0
        with open(stat_path, "r") as f:
            cols = [int(x) for x in f.read().split()]
        if len(cols) < 11:
            return 0
        total_sectors = cols[2] + cols[6]
        in_flight = cols[8]
        now_m = time.monotonic()
        with _PY_BLOCK_IDLE_LOCK:
            prev = _PY_BLOCK_IDLE_STATE.get(dev)
            if prev is None or prev[0] != total_sectors or in_flight > 0:
                _PY_BLOCK_IDLE_STATE[dev] = (total_sectors, now_m)
                return 0
            return int(max(0.0, now_m - prev[1]))
    except Exception:
        return 0


def get_sys_snapshot_rust(include_top_procs=False, top_n=3, target_block_dev="/dev/sda"):
    """
    Chụp nhanh telemetry hệ thống Linux (`/proc/stat`, `/proc/meminfo`, `/proc/net/dev`,
    thermal, PWM, `hdd_idle_seconds`, và `top_processes`) bằng Rust C-ABI zero-sleep.
    """
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_sys_snapshot_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_sys_snapshot_json(
            1 if include_top_procs else 0,
            int(max(1, top_n)),
            str(target_block_dev or "/dev/sda").encode("utf-8"),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        snap = json.loads(raw_json)
        return snap if isinstance(snap, dict) and snap.get("ok") else None
    except Exception as e:
        log.warning("Rust sys_snapshot failed: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def reclaim_resources_rust(tmp_dir="/tmp", emergency_drop_mb=0):
    """
    Dọn tiến trình mồ côi & rác `/tmp` bằng Rust C-ABI, bảo toàn VFS/SQLite page cache.
    """
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_reclaim_resources_json"):
        return None
    ptr = None
    try:
        ptr = _RUST_LIB.nas_hasher_reclaim_resources_json(
            str(tmp_dir or "/tmp").encode("utf-8"),
            int(max(0, emergency_drop_mb)),
        )
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        rep = json.loads(raw_json)
        return rep if isinstance(rep, dict) and rep.get("ok") else None
    except Exception as e:
        log.warning("Rust reclaim_resources failed: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def parse_smartctl_rust(raw_text, serial_hints=()):
    """Bóc tách kết quả `smartctl` (hỗ trợ STANDBY/SLEEP + đối chiếu Serial) bằng Rust C-ABI."""
    if not raw_text:
        return None
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_parse_smart_json"):
        return None
    ptr = None
    try:
        hints_json = json.dumps([str(s) for s in (serial_hints or ())], ensure_ascii=False).encode("utf-8")
        ptr = _RUST_LIB.nas_hasher_parse_smart_json(str(raw_text).encode("utf-8"), hints_json)
        if not ptr:
            return None
        raw_json = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        res = json.loads(raw_json)
        return res if isinstance(res, dict) else None
    except Exception as e:
        log.warning("Rust parse_smartctl failed: %s", e)
        return None
    finally:
        if ptr and hasattr(_RUST_LIB, "nas_hasher_free_string"):
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def flush_metrics_batch_rust(db_path, samples, prune_old=False):
    """Ghi gộp lô mẫu metrics vào SQLite trong 1 transaction duy nhất qua `nas_indexer rpc`."""
    if not db_path:
        return None
    if not samples and not prune_old:
        return 0
    _, res = _call_indexer_rpc({
        "op": "flush_metrics_batch",
        "db_path": str(db_path),
        "metrics_samples": list(samples or []),
        "prune_old": bool(prune_old),
    })
    if isinstance(res, dict) and "written" in res:
        return int(res["written"])
    return None


def compute_daily_report_rust(db_path, report_date):
    """Tổng hợp báo cáo 24h streaming trong Rust qua `nas_indexer rpc`."""
    if not db_path or not os.path.isfile(db_path) or not report_date:
        return (False, None)
    called, res = _call_indexer_rpc({
        "op": "daily_report_stats",
        "db_path": str(db_path),
        "report_date": str(report_date),
    })
    if not called:
        return (False, None)
    return (True, res if isinstance(res, dict) else None)


def _call_hasher_json(func_name, *args):
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_free_string"):
        return None
    fn = getattr(_RUST_LIB, func_name, None)
    if fn is None:
        return None
    ptr = None
    try:
        ptr = fn(*args)
        if not ptr:
            return None
        raw = ctypes.string_at(ptr).decode("utf-8", errors="ignore")
        return json.loads(raw)
    except Exception as e:
        log.warning("Rust %s failed: %s", func_name, e)
        return None
    finally:
        if ptr:
            try:
                _RUST_LIB.nas_hasher_free_string(ptr)
            except Exception:
                pass


def get_cpu_temp_mc_rust():
    """Đọc nhiệt độ CPU dạng millidegree Celsius (ví dụ 45000 = 45°C) bằng Rust C-ABI không glob."""
    if not _init_rust_bridge() or not hasattr(_RUST_LIB, "nas_hasher_cpu_temp_mc"):
        return None
    try:
        val = int(_RUST_LIB.nas_hasher_cpu_temp_mc())
        return val if val > 0 else None
    except Exception:
        return None


def probe_system_health_rust(hdd_mount="/srv/dev-disk-by-label-data", net_iface="eth0"):
    """Kiểm tra `tailscaled`, `nginx`, mount HDD và IPv4 `eth0` bằng Rust không fork tiến trình con."""
    res = _call_hasher_json(
        "nas_hasher_system_health_probe_json",
        str(hdd_mount or "/srv/dev-disk-by-label-data").encode("utf-8"),
        str(net_iface or "eth0").encode("utf-8"),
    )
    return res if isinstance(res, dict) and res.get("ok") else None


def list_proc_group_members_rust(pgid):
    """Liệt kê danh sách `[(pid, ppid), ...]` thuộc `pgid` bằng Rust C-ABI 1 lượt đọc `/proc`."""
    try:
        pgid_int = int(pgid)
    except Exception:
        return None
    if pgid_int <= 1:
        return []
    res = _call_hasher_json("nas_hasher_proc_group_members_json", pgid_int)
    if isinstance(res, list):
        return [(int(pair[0]), int(pair[1])) for pair in res if isinstance(pair, list) and len(pair) == 2]
    return None


def scrub_stale_zero_byte_files_rust(roots, max_seconds=10.0, min_age_seconds=600.0):
    """Quét và xóa tệp tạm 0-byte quá hạn trên nhiều thư mục gốc bằng Rust `walkdir`."""
    if not roots:
        return (0, 0)
    payload = json.dumps([str(r) for r in roots if r], ensure_ascii=False).encode("utf-8")
    res = _call_hasher_json(
        "nas_hasher_scrub_zero_byte_json",
        payload,
        float(max_seconds),
        float(min_age_seconds),
    )
    if isinstance(res, dict) and "removed" in res:
        return (int(res.get("removed", 0)), int(res.get("scanned", 0)))
    return None


def clean_trash_dirs_rust(trash_dirs, max_age_seconds):
    """Dọn `.trash/` quá hạn theo `max(mtime, ctime)` bằng Rust `symlink_metadata`."""
    if not trash_dirs:
        return 0
    payload = json.dumps([str(d) for d in trash_dirs if d], ensure_ascii=False).encode("utf-8")
    res = _call_hasher_json("nas_hasher_clean_trash_json", payload, float(max_age_seconds))
    if isinstance(res, dict) and "deleted" in res:
        return int(res["deleted"])
    return None


def clean_aged_shallow_tmp_rust(roots, max_seconds=20.0, min_age_seconds=1800.0,
                                exclude_paths=(), prefixes=(), dirs_only=False):
    """Dọn nhanh các mục con cấp 1 quá hạn trong danh sách thư mục tạm bằng Rust."""
    if not roots:
        return 0
    r_json = json.dumps([str(r) for r in roots if r], ensure_ascii=False).encode("utf-8")
    e_json = json.dumps([str(x) for x in (exclude_paths or ()) if x], ensure_ascii=False).encode("utf-8")
    p_json = json.dumps([str(p) for p in (prefixes or ()) if p], ensure_ascii=False).encode("utf-8")
    res = _call_hasher_json(
        "nas_hasher_clean_shallow_tmp_json",
        r_json,
        float(max_seconds),
        float(min_age_seconds),
        e_json,
        p_json,
        1 if dirs_only else 0,
    )
    if isinstance(res, dict) and "deleted" in res:
        return int(res["deleted"])
    return None


def clean_livestream_junk_rust(livestream_dir, tmp_dir="/tmp", active_paths=(), active_basenames=()):
    """Dọn file rác Livestream + `/tmp` bằng Rust C-ABI, trả về `(removed, orphan_ts_candidate)`."""
    if not livestream_dir:
        return None
    ap_json = json.dumps([str(p) for p in (active_paths or ()) if p], ensure_ascii=False).encode("utf-8")
    ab_json = json.dumps([str(b) for b in (active_basenames or ()) if b], ensure_ascii=False).encode("utf-8")
    res = _call_hasher_json(
        "nas_hasher_clean_livestream_junk_json",
        str(livestream_dir).encode("utf-8"),
        str(tmp_dir or "/tmp").encode("utf-8"),
        ap_json,
        ab_json,
    )
    if isinstance(res, dict) and "removed" in res:
        return (int(res.get("removed", 0)), res.get("orphan_ts_candidate"))
    return None


def max_prefix_file_size_rust(dir_path, prefix):
    """Tìm dung lượng lớn nhất của file bắt đầu bằng `prefix` trong `dir_path` bằng Rust C-ABI."""
    if not dir_path or not prefix or not _init_rust_bridge():
        return None
    fn = getattr(_RUST_LIB, "nas_hasher_max_prefix_file_size", None)
    if fn is None:
        return None
    try:
        return int(fn(str(dir_path).encode("utf-8"), str(prefix).encode("utf-8")))
    except Exception:
        return None


def eval_tiktok_watch_batch_rust(items, html_cap=786432):
    """Đọc trực tiếp file HTML tạm của `curl` và đánh giá trạng thái TikTok Live trong Rust."""
    if not items:
        return []
    payload = json.dumps(list(items), ensure_ascii=False).encode("utf-8")
    res = _call_hasher_json("nas_hasher_eval_tiktok_watch_batch_json", payload, int(max(0, html_cap)))
    return res if isinstance(res, list) else None


def create_private_backup_tar_gz_rust(dst_path, entries, created_at, hostname="unknown", webdav_root=""):
    """Tạo gói backup `.tar.gz` riêng tư (`0o600`, `O_EXCL|O_NOFOLLOW`) kèm `manifest.json` bằng Rust."""
    if not dst_path or entries is None:
        return None
    payload = json.dumps([
        {"src": str(s), "arcname": str(a), "critical": bool(c)}
        for s, a, c in entries
    ], ensure_ascii=False).encode("utf-8")
    res = _call_hasher_json(
        "nas_hasher_create_backup_tar_gz_json",
        str(dst_path).encode("utf-8"),
        payload,
        str(created_at or "").encode("utf-8"),
        str(hostname or "unknown").encode("utf-8"),
        str(webdav_root or "").encode("utf-8"),
    )
    return res if isinstance(res, dict) else None


def smart_organize_candidates_page_rust(db_path, expected_root, filter_mode=0, after_path="",
                                        limit=512, expected_generation=None, expected_revision=None,
                                        now_secs=0.0, freshness_secs=300.0, tz_offset_secs=0):
    """Đọc trang ứng viên Smart Organize (`512` tệp/trang) qua `nas_indexer rpc`."""
    if not db_path or not os.path.isfile(db_path) or not expected_root:
        return None
    req = {
        "op": "smart_organize_page",
        "db_path": str(db_path),
        "expected_root": str(expected_root),
        "filter_mode": int(filter_mode),
        "after_path": str(after_path or ""),
        "limit": int(limit),
        "now_secs": float(now_secs),
        "freshness_secs": float(freshness_secs),
        "tz_offset_secs": int(tz_offset_secs),
    }
    if expected_generation is not None:
        req["expected_generation"] = int(expected_generation)
    if expected_revision is not None:
        req["expected_revision"] = int(expected_revision)
    _, rpc_res = _call_indexer_rpc(req)
    return rpc_res if isinstance(rpc_res, dict) else None
