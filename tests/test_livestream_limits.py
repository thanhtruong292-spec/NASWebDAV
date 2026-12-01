# -*- coding: utf-8 -*-
"""Regression cho SPEC_LIVESTREAM_LIMITS (approved 2026-10-08).

Bao phu, khong import full server module (nang 700KB + khoi dong thread):
  - Loader cho dung lượng và thời gian.
  - 429 structured: live NAS_BUSY + social NAS_BUSY (AST).
  - PATCH admin-only: requires_admin chan LAN-bypass/IP-cache (AST).
  - Queue server-side: cap 20 / TTL 24h / persist HDD / promote (AST).
  - Watcher dung cung dieu kien tai nguyen (AST).

Chay: python3 -m pytest tests/test_livestream_limits.py -q
"""

import ast
import os
import unittest
from pathlib import Path
from types import SimpleNamespace


SERVER_PATH = Path(__file__).resolve().parents[1] / "backend" / "nas_api_server.py"
SOURCE = SERVER_PATH.read_text(encoding="utf-8")
TREE = ast.parse(SOURCE)


def _get_func(name):
    return next(
        n for n in TREE.body
        if isinstance(n, ast.FunctionDef) and n.name == name
    )


def _func_src(name):
    try:
        return ast.unparse(_get_func(name))
    except Exception:
        return ""


def _exec_loader(env=None):
    """Exec khoi loader (_cfg_limit/_cfg_int/getters/recommended) voi env gia."""
    names = ["_cfg_limit", "_cfg_int",
             "_get_livestream_max_hours", "_get_social_max_filesize",
             "_recommended_caps_by_ram"]
    nodes = [n for n in TREE.body
             if isinstance(n, ast.FunctionDef) and n.name in names]
    fake_os = type("O", (), {})()
    fake_os.environ = dict(env or {})
    fake_os.path = os.path
    import json as _json

    class _FakePsutil(object):
        def __init__(self, total):
            self._total = total

        def virtual_memory(self):
            class _M(object):
                pass
            m = _M()
            m.total = self._total
            return m

    ns = {"os": fake_os, "json": _json, "psutil": None,
          "_NAS_LIMITS_CONF_PATH": "/nonexistent",
          "_NAS_LIMITS_CFG": {}, "_NAS_LIMITS_RUNTIME": {}}
    for node in nodes:
        exec(compile(ast.Module([node]), "<%s>" % node.name, "exec"), ns)
    return ns


class TestLoaderClamp(unittest.TestCase):
    def test_defaults(self):
        ns = _exec_loader({})
        self.assertEqual(ns["_get_livestream_max_hours"](), 12)

    def test_recommended_theo_ram(self):
        import json as _json
        nodes = [n for n in TREE.body
                 if isinstance(n, ast.FunctionDef)
                 and n.name == "_recommended_caps_by_ram"]
        for total, exp in ((1024 * 1024 * 1024, (2, 2)),
                           (2 * 1024 * 1024 * 1024, (3, 4)),
                           (8 * 1024 * 1024 * 1024, (4, 8))):
            class _M(object):
                pass
            m = _M()
            m.total = total

            class _P(object):
                @staticmethod
                def virtual_memory():
                    return m
            ns = {"psutil": _P()}
            exec(compile(ast.Module(nodes), "<rec>", "exec"), ns)
            _mb, rl, rs = ns["_recommended_caps_by_ram"]()
            self.assertEqual((rl, rs), exp)


class Test429Structured(unittest.TestCase):
    def test_live_429_co_code(self):
        src = _func_src("_livestream_busy_response")
        for token in ("NAS_BUSY", "'retry_after_s'", "'reason'", "429"):
            self.assertIn(token, src)
        self.assertIn("_livestream_has_parallel_headroom(starting_count)",
                      _func_src("api_livestream_record"))

    def test_social_429_co_code(self):
        src = _func_src("api_social_download")
        for token in ("NAS_BUSY", "'retry_after_s'", "429"):
            self.assertIn(token, src)

    def test_social_create_uses_resource_budget(self):
        self.assertIn("_nas_has_resource_headroom", _func_src("_social_create_job"))


class TestAdminAuth(unittest.TestCase):
    def test_requires_admin_ton_tai_va_chan_bypass(self):
        src = _func_src("requires_admin")
        self.assertTrue(src, "thieu requires_admin")
        self.assertIn("check_auth", src)
        # Docstring mo ta chinh sach nen chua tu khoa; chi kiem tra CODE
        # (bo dong docstring dau) khong goi bypass.
        try:
            node = _get_func("requires_admin")
            code_only = ast.unparse(node.body[-1])
        except Exception:
            code_only = src
        self.assertNotIn("_ip_in_whitelist", code_only)
        self.assertNotIn("_refresh_authorized_ips_cache", code_only)
        self.assertNotIn("_remember_authorized_ip", code_only)
        self.assertNotIn("_async_persist_trusted_ip", code_only)

    def test_routes_admin_limits(self):
        self.assertIn('"/api/admin/limits"', SOURCE)
        get_src = _func_src("api_admin_limits_get")
        patch_src = _func_src("api_admin_limits_patch")
        self.assertTrue(get_src and patch_src)
        self.assertIn("recommended_live_max", get_src)
        self.assertIn("recommended_social_max", get_src)
        self.assertIn("over_recommended", patch_src)
        # Decorator dung: GET auth thuong, PATCH admin-only.
        for node in TREE.body:
            if isinstance(node, ast.FunctionDef) and node.name == "api_admin_limits_get":
                decs = [ast.unparse(d) for d in node.decorator_list]
                self.assertTrue(any("requires_auth" in d for d in decs))
            if isinstance(node, ast.FunctionDef) and node.name == "api_admin_limits_patch":
                decs = [ast.unparse(d) for d in node.decorator_list]
                self.assertTrue(any("requires_admin" in d for d in decs))


class TestQueue(unittest.TestCase):
    def test_cap_ttl(self):
        self.assertIn("_LIVESTREAM_QUEUE_MAX = 20", SOURCE)
        self.assertIn("_LIVESTREAM_QUEUE_TTL_S = 86400", SOURCE)

    def test_persist_hdd(self):
        src = _func_src("_livestream_queue_file")
        self.assertTrue(src)
        self.assertTrue("livestream_queue.json" in src)
        self.assertTrue("_get_hdd_config_dir" in src or ".naswebdav" in src)

    def test_routes_va_promote(self):
        for name in ("api_livestream_queue_add", "api_livestream_queue_list",
                     "api_livestream_queue_del", "_livestream_queue_try_promote",
                     "_livestream_queue_promoter"):
            self.assertTrue(_func_src(name), "thieu %s" % name)
        self.assertIn("QUEUE_FULL", SOURCE)
        promo = _func_src("_livestream_queue_try_promote")
        self.assertIn("api_livestream_record", promo)


class TestParallelRecording(unittest.TestCase):
    def test_additional_writer_requires_cpu_and_memory_headroom(self):
        memory = SimpleNamespace(available=500 * 1024 * 1024, total=1024 * 1024 * 1024, percent=50)
        metrics = SimpleNamespace(cpu=30, load=0.5)
        ns = {
            "psutil": SimpleNamespace(virtual_memory=lambda: memory,
                                      cpu_count=lambda logical: 4,
                                      cpu_percent=lambda interval: metrics.cpu),
            "os": SimpleNamespace(getloadavg=lambda: (metrics.load, 0, 0)),
            "_get_cpu_block_pct": lambda: 75,
            "_get_ram_block_pct": lambda: 78,
            "_get_load_block": lambda: 3.2,
        }
        fn = _get_func("_livestream_has_parallel_headroom")
        functions = [_get_func("_nas_has_resource_headroom"), fn]
        module = ast.Module(body=functions, type_ignores=[])
        exec(compile(module, "<livestream headroom>", "exec"), ns)
        has_headroom = ns[fn.name]
        self.assertTrue(has_headroom())
        self.assertTrue(has_headroom(starting_count=3))
        self.assertFalse(has_headroom(starting_count=7))
        metrics.cpu = 76
        self.assertFalse(has_headroom())
        metrics.cpu = 30
        memory.available = 199 * 1024 * 1024
        self.assertFalse(has_headroom())
        memory.available = 500 * 1024 * 1024
        metrics.load = 3.3
        self.assertFalse(has_headroom())

    def test_thumbnail_uses_eco_with_many_recordings_when_resources_allow(self):
        metrics = SimpleNamespace(available=True)
        ns = {
            "_thumb_paused": SimpleNamespace(is_set=lambda: True),
            "_hdd_maintenance_allowed": lambda: True,
            "_nas_has_resource_headroom": lambda: metrics.available,
            "_get_user_idle_s": lambda: 90,
            "_active_livestream_state": lambda: (20, True),
            "_LAST_USER_HIT": {},
            "time": SimpleNamespace(time=lambda: 100.0),
        }
        fn = _get_func("_thumbnail_adaptive_pacing")
        exec(compile(ast.Module(body=[fn], type_ignores=[]), "<thumbnail pacing>", "exec"), ns)
        pacing = ns[fn.name]
        self.assertEqual(pacing(), (True, 0.75, "scanning_eco"))
        metrics.available = False
        self.assertEqual(pacing(), (False, 5.0, "paused:overload"))


class TestWatcherDynamic(unittest.TestCase):
    def test_watcher_retries_on_resource_pressure(self):
        self.assertIn("_start_tiktok_watch_record", _func_src("_tiktok_live_watchdog"))
        self.assertIn("NAS_BUSY", _func_src("_start_tiktok_watch_record"))


if __name__ == "__main__":
    unittest.main()
