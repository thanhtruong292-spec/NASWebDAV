"""Run metrics history against a private SQLite fixture, without starting NAS workers."""
import ast
import sqlite3
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest


@pytest.mark.parametrize("count", [0, 1, 3, 119, 120, 121, 239, 240, 1347])
def test_history_endpoints_and_missing_temperature(tmp_path, count):
    source = Path(__file__).resolve().parents[1] / "backend/nas_api_server.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    fn = next(n for n in tree.body if getattr(n, "name", "") == "api_metrics_history")
    fn.decorator_list = []
    tree.body = [fn]
    path = tmp_path / "metrics.db"
    db = sqlite3.connect(str(path))
    db.execute("CREATE TABLE system_metrics_history(timestamp, cpu_percent, ram_percent, cpu_temp, hdd_temp, net_rx_kbps, net_tx_kbps)")
    db.execute("CREATE TABLE fan_events(id INTEGER PRIMARY KEY, epoch, running, hdd, changed)")
    start = int(time.time()) - 1500
    for i in range(count):
        hdd = None if i == 0 else (0 if i == 1 else 42)
        db.execute("INSERT INTO system_metrics_history VALUES(datetime(?,'unixepoch'),?,0,45,?,0,0)", (start+i, i, hdd))
    db.execute("INSERT INTO fan_events VALUES(1,?,1,42,1)", (start,))
    db.commit()
    db.close()
    scope = dict(sqlite3=sqlite3, time=time, TELEMETRY_DB_PATH=path.as_posix(),
                 request=SimpleNamespace(args={"hours": "24"}), jsonify=lambda payload: payload,
                 _METRICS_RING_LOCK=threading.Lock(), _METRICS_RING_BUFFER=[])
    exec(compile(tree, str(source), "exec"), scope)
    result = scope["api_metrics_history"]()
    series = result["cpu_percent"]
    assert len(series) == result["count"] == min(120, count)
    assert sorted(set(series)) == series
    if count:
        assert (series[0], series[-1]) == (0, count-1)
    assert result["hdd_temp"] == [None if i < 2 else 42 for i in series]
    assert result["fan_events"][0]["hdd"] == 42
