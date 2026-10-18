"""R4-F: rich-media / integrity workers write worker_heartbeats (migration 46)."""

from __future__ import annotations

import json
import os
import sys
import threading
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audit.worker_heartbeat import WorkerHeartbeat  # noqa: E402


def _conn():
    cur = MagicMock()
    conn = MagicMock()
    conn.cursor.return_value.__enter__.return_value = cur
    return conn, cur


def test_beat_upserts_worker_row_and_closes_connection():
    conn, cur = _conn()
    hb = WorkerHeartbeat("rich-media-worker", lambda: conn, meta=lambda: {"jobs": 2})

    assert hb.beat() is True

    sql, params = cur.execute.call_args.args
    assert "INSERT INTO worker_heartbeats" in sql
    assert "ON CONFLICT (worker_name) DO UPDATE" in sql
    assert params[0] == "rich-media-worker"
    assert params[1]  # host
    meta = json.loads(params[2])
    assert meta["jobs"] == 2 and "pid" in meta
    conn.commit.assert_called_once()
    conn.close.assert_called_once()


def test_db_failure_never_raises_into_the_worker():
    def broken_connect():
        raise RuntimeError("connection refused")

    hb = WorkerHeartbeat("integrity-worker", broken_connect)

    assert hb.beat() is False
    assert hb.beat() is False  # still alive, still retrying


def test_write_failure_still_closes_connection():
    conn, cur = _conn()
    cur.execute.side_effect = RuntimeError("relation does not exist")
    hb = WorkerHeartbeat("integrity-worker", lambda: conn)

    assert hb.beat() is False
    conn.close.assert_called_once()


def test_thread_beats_until_stopped():
    beats = threading.Event()
    conn, cur = _conn()
    cur.execute.side_effect = lambda *_a: beats.set()
    hb = WorkerHeartbeat("rich-media-worker", lambda: conn, interval_seconds=1)

    hb.start()
    try:
        assert beats.wait(2)
    finally:
        hb.stop()
    assert hb._thread is not None and not hb._thread.is_alive()


def test_workers_register_distinct_heartbeat_names():
    from audit.integrity import worker as integrity_worker
    from audit.rich_media import worker as rich_media_worker

    assert rich_media_worker.HEARTBEAT_WORKER_NAME == "rich-media-worker"
    assert integrity_worker.HEARTBEAT_WORKER_NAME == "integrity-worker"
