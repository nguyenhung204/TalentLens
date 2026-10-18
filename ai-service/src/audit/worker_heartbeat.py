"""Periodic liveness row in ``worker_heartbeats`` (migration 46).

The gateway admin ops page reads the table and shows a worker as down when
its row is older than 60 s. Heartbeats are best effort: a database error is
logged (throttled) and retried on the next tick, never raised into the worker.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import threading
import time
from typing import Any, Callable

logger = logging.getLogger(__name__)

HEARTBEAT_INTERVAL_SECONDS = float(os.environ.get("WORKER_HEARTBEAT_INTERVAL_SECONDS", "15"))
# One warning per this many seconds while the database stays unreachable.
_ERROR_LOG_INTERVAL_SECONDS = 60.0

UPSERT_SQL = """
    INSERT INTO worker_heartbeats (worker_name, host, last_seen_at, meta)
    VALUES (%s, %s, NOW(), %s::jsonb)
    ON CONFLICT (worker_name) DO UPDATE
       SET host = EXCLUDED.host,
           last_seen_at = EXCLUDED.last_seen_at,
           meta = EXCLUDED.meta
"""


def write_heartbeat(conn: Any, worker_name: str, host: str, meta: dict[str, Any]) -> None:
    with conn.cursor() as cur:
        cur.execute(UPSERT_SQL, (worker_name, host, json.dumps(meta, default=str)))
    conn.commit()


class WorkerHeartbeat:
    """Daemon thread that upserts ``worker_name``'s row every interval."""

    def __init__(
        self,
        worker_name: str,
        connect: Callable[[], Any],
        *,
        interval_seconds: float = HEARTBEAT_INTERVAL_SECONDS,
        meta: Callable[[], dict[str, Any]] | None = None,
    ) -> None:
        self._worker_name = worker_name
        self._connect = connect
        self._interval = max(1.0, float(interval_seconds))
        self._meta = meta
        self._host = os.environ.get("HOSTNAME") or socket.gethostname()
        self._started_at = time.time()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._last_error_log = 0.0

    def beat(self) -> bool:
        """One heartbeat; returns False (and logs, throttled) on any failure."""
        conn = None
        try:
            meta: dict[str, Any] = {"pid": os.getpid(), "started_at": self._started_at}
            if self._meta is not None:
                meta.update(self._meta() or {})
            conn = self._connect()
            write_heartbeat(conn, self._worker_name, self._host, meta)
            return True
        except Exception as exc:  # noqa: BLE001 - liveness must never kill the worker
            now = time.monotonic()
            if now - self._last_error_log >= _ERROR_LOG_INTERVAL_SECONDS:
                self._last_error_log = now
                logger.warning("Heartbeat write failed worker=%s: %s", self._worker_name, exc)
            return False
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:  # noqa: BLE001
                    pass

    def _run(self) -> None:
        while not self._stop.is_set():
            self.beat()
            self._stop.wait(self._interval)

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._run, name=f"heartbeat-{self._worker_name}", daemon=True
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
