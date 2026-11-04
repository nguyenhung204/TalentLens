"""``infrastructure.unit_of_work``: one commit per block, one rollback on error (I9)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from infrastructure.unit_of_work import unit_of_work  # noqa: E402
from tests.fakes import FakeDbConnection  # noqa: E402


class _CountingConnection(FakeDbConnection):
    """FakeDbConnection that also counts rollbacks (and can make them fail)."""

    def __init__(self, *, rollback_error: BaseException | None = None) -> None:
        super().__init__()
        self.rollbacks = 0
        self._rollback_error = rollback_error

    def rollback(self) -> None:
        self.rollbacks += 1
        if self._rollback_error is not None:
            raise self._rollback_error


def test_success_commits_exactly_once_and_never_rolls_back():
    conn = _CountingConnection()
    with unit_of_work(conn) as uow_conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO t VALUES (%s)", (1,))
            cur.execute("UPDATE t SET x = %s", (2,))
    assert uow_conn is conn
    assert conn.commits == 1
    assert conn.rollbacks == 0
    assert [sql for sql, _ in conn.executed] == ["INSERT INTO t VALUES (%s)", "UPDATE t SET x = %s"]


def test_exception_rolls_back_once_reraises_and_does_not_commit():
    conn = _CountingConnection()
    with pytest.raises(RuntimeError, match="boom"):
        with unit_of_work(conn):
            with conn.cursor() as cur:
                cur.execute("INSERT INTO t VALUES (%s)", (1,))
            raise RuntimeError("boom")
    assert conn.commits == 0
    assert conn.rollbacks == 1


def test_rollback_failure_is_swallowed_and_original_error_wins(caplog):
    conn = _CountingConnection(rollback_error=ConnectionError("socket closed"))
    with caplog.at_level("DEBUG", logger="infrastructure.unit_of_work"):
        with pytest.raises(ValueError, match="original"):
            with unit_of_work(conn):
                raise ValueError("original")
    assert conn.commits == 0
    assert conn.rollbacks == 1
    assert any("rollback failed" in r.getMessage() for r in caplog.records)


def test_two_blocks_are_two_transactions():
    conn = _CountingConnection()
    with unit_of_work(conn):
        pass
    with unit_of_work(conn):
        pass
    assert conn.commits == 2
    assert conn.rollbacks == 0


def test_commit_failure_rolls_back_once_and_propagates():
    class _CommitFails(_CountingConnection):
        def commit(self) -> None:
            raise OSError("commit lost")

    conn = _CommitFails()
    with pytest.raises(OSError, match="commit lost"):
        with unit_of_work(conn):
            pass
    assert conn.rollbacks == 1


def test_base_exception_still_rolls_back():
    conn = _CountingConnection()
    with pytest.raises(KeyboardInterrupt):
        with unit_of_work(conn):
            raise KeyboardInterrupt()
    assert conn.commits == 0
    assert conn.rollbacks == 1


def test_commit_failure_rolls_back_once_and_reraises():
    class _FailingCommit(_CountingConnection):
        def commit(self) -> None:
            super().commit()
            raise ConnectionError("commit failed")

    conn = _FailingCommit()
    with pytest.raises(ConnectionError, match="commit failed"):
        with unit_of_work(conn):
            pass
    assert conn.commits == 1
    assert conn.rollbacks == 1


def test_commit_failure_with_failing_rollback_still_reraises_commit_error():
    class _FailingCommit(_CountingConnection):
        def commit(self) -> None:
            super().commit()
            raise ConnectionError("commit failed")

    conn = _FailingCommit(rollback_error=ConnectionError("socket closed"))
    with pytest.raises(ConnectionError, match="commit failed"):
        with unit_of_work(conn):
            pass
    assert conn.commits == 1
    assert conn.rollbacks == 1
