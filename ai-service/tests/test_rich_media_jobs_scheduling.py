"""Rich-media job queue: fresh-first claims, retry cap, continuous draining."""

from __future__ import annotations

import os
import sqlite3
import sys
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.rich_media import jobs, worker
from audit.rich_media.jobs import CLAIM_ORDER_SQL, RichMediaJob


class _Cursor:
    def __init__(self, conn: "_Conn") -> None:
        self._conn = conn
        self.rowcount = 1
        self._row: Any = None

    def execute(self, sql: str, params: Any = None) -> None:
        self._conn.executed.append((sql, params))
        self._row = self._conn.rows.pop(0) if self._conn.rows else None

    def fetchone(self) -> Any:
        return self._row

    def __enter__(self) -> "_Cursor":
        return self

    def __exit__(self, *_exc: object) -> None:
        return None


class _Conn:
    def __init__(self, rows: list[Any] | None = None) -> None:
        self.rows = list(rows or [])
        self.executed: list[tuple[str, Any]] = []

    def cursor(self) -> _Cursor:
        return _Cursor(self)

    def commit(self) -> None:
        return None


def _due_order(rows: list[tuple[str, int, str, str]]) -> list[str]:
    """Apply the production ORDER BY to rows in an in-memory SQL engine."""
    db = sqlite3.connect(":memory:")
    db.execute(
        "CREATE TABLE rich_media_jobs (session_id TEXT, attempt_count INT,"
        " next_attempt_at TEXT, created_at TEXT)"
    )
    db.executemany("INSERT INTO rich_media_jobs VALUES (?, ?, ?, ?)", rows)
    return [
        r[0]
        for r in db.execute(
            f"SELECT session_id FROM rich_media_jobs ORDER BY {CLAIM_ORDER_SQL}"
        )
    ]


def test_fresh_pending_job_is_claimed_before_overdue_retries():
    rows = [
        (f"retry-{i}", 3, f"2026-10-17T10:0{i}:00", "2026-10-16T00:00:00")
        for i in range(5)
    ]
    rows.append(("fresh", 0, "2026-10-17T11:00:00", "2026-10-17T11:00:00"))
    order = _due_order(rows)
    assert order[0] == "fresh"
    # Retries still go by due time among themselves.
    assert order[1:] == [f"retry-{i}" for i in range(5)]


def test_claim_query_uses_fresh_first_order_and_skip_locked():
    conn = _Conn(rows=[("s-1", 2, 0)])
    job = jobs.claim_due_job(conn)
    assert job is not None and job.session_id == "s-1"
    assert all(sql.strip().upper() != "BEGIN" for sql, _ in conn.executed)
    select_sql = conn.executed[0][0]
    assert CLAIM_ORDER_SQL in select_sql
    assert "FOR UPDATE SKIP LOCKED" in select_sql


def _job(attempts: int) -> RichMediaJob:
    return RichMediaJob(
        session_id="s-1", manifest_revision=1, lease_token="t", attempt_count=attempts
    )


def test_retry_backs_off_then_fails_after_max_attempts(monkeypatch):
    monkeypatch.setattr(jobs, "MAX_ATTEMPTS", 3)
    delays = []
    statuses = []
    for attempts in range(3):
        conn = _Conn()
        assert jobs.schedule_retry(conn, _job(attempts), "No verified camera/screen media")
        params = conn.executed[0][1]
        statuses.append(params[0])
        delays.append(params[2])
    assert statuses == ["retry_wait", "retry_wait", "failed"]
    assert delays[0] < delays[1] < delays[2]


class _FakeWorker(worker.RichMediaWorker):
    def __init__(self) -> None:  # skip MinIO/env wiring
        import threading

        self._stop = threading.Event()
        self._last_reconcile_at = 0.0
        self.ran: list[str] = []

    def _run_job(self, conn, job) -> None:
        self.ran.append(job.session_id)


def test_drain_runs_several_due_jobs_in_one_pass(monkeypatch):
    queue = [_job(0), _job(2), _job(4)]
    monkeypatch.setattr(worker, "claim_due_job", lambda _c: queue.pop(0) if queue else None)
    monkeypatch.setattr(worker, "JOBS_PER_PASS", 5)
    w = _FakeWorker()
    assert w._drain_due_jobs(object()) == 3
    assert len(w.ran) == 3


def test_drain_stops_at_jobs_per_pass(monkeypatch):
    queue = [_job(0) for _ in range(10)]
    monkeypatch.setattr(worker, "claim_due_job", lambda _c: queue.pop(0) if queue else None)
    monkeypatch.setattr(worker, "JOBS_PER_PASS", 4)
    w = _FakeWorker()
    assert w._drain_due_jobs(object()) == 4
    assert len(queue) == 6


def test_job_loop_drains_without_waiting_for_reconcile_interval(monkeypatch):
    """Draining is no longer gated by the 30s reconcile cadence."""
    passes = []
    w = _FakeWorker()
    w._last_reconcile_at = float("inf")  # reconcile never due
    monkeypatch.setattr(worker, "JOBS_PER_PASS", 2)

    def fake_pass() -> int:
        passes.append(1)
        if len(passes) >= 3:
            w._stop.set()
            return 0
        return 2  # full pass -> loop again immediately

    monkeypatch.setattr(w, "_drain_pass", fake_pass)
    monkeypatch.setattr(worker, "JOB_LOOP_TICK_SECONDS", 60.0)
    w._job_loop()
    assert len(passes) == 3
