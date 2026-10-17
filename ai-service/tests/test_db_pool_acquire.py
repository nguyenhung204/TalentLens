"""Pool exhaustion waits (bounded) and is surfaced as a retryable failure."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import psycopg2
import pytest
from psycopg2.pool import PoolError

from infrastructure import db_pool
from infrastructure.db_pool import acquire_connection


def test_waits_for_a_returned_connection_instead_of_failing():
    pool = MagicMock()
    conn = object()
    pool.getconn.side_effect = [PoolError("exhausted"), PoolError("exhausted"), conn]
    assert acquire_connection(pool, timeout_seconds=5) is conn
    assert pool.getconn.call_count == 3


def test_gives_up_with_pool_error_after_the_timeout():
    pool = MagicMock()
    pool.getconn.side_effect = PoolError("exhausted")
    with pytest.raises(PoolError, match="waited"):
        acquire_connection(pool, timeout_seconds=0.05)


def test_dsn_requires_password_without_database_url(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("DB_PASSWORD", raising=False)
    with pytest.raises(RuntimeError, match="DB_PASSWORD"):
        db_pool.database_dsn()
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h:5432/d")
    assert db_pool.database_dsn() == "postgresql://u:p@h:5432/d"


def test_analysis_persist_raises_pool_error_instead_of_dropping_result():
    from cv_analysis.repository import AnalysisRepository

    repo = AnalysisRepository()
    repo._pg_pool = object()  # persistence enabled

    def exhausted():
        raise PoolError("exhausted")

    with (
        patch("infrastructure.db_pool.pooled_connection", exhausted),
        patch("cv_analysis.repository.asdict", return_value={}),
    ):
        with pytest.raises(PoolError):
            repo._persist_to_pg("u", "f", "en", MagicMock())


def test_analysis_persist_retries_once_after_connection_loss():
    from cv_analysis.repository import AnalysisRepository
    from tests.fakes import FakeDbConnection

    repo = AnalysisRepository()
    repo._pg_pool = object()
    good = FakeDbConnection()
    attempts = iter([good.factory(psycopg2.OperationalError("gone")), good.factory()])

    with (
        patch("infrastructure.db_pool.pooled_connection", lambda: next(attempts)()),
        patch("cv_analysis.repository.asdict", return_value={}),
    ):
        repo._persist_to_pg("u", "f", "en", MagicMock())
    assert good.statements("INSERT INTO cv_analysis_results")
