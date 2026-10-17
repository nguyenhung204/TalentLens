"""Atomic idempotency claims (memory + durable PostgreSQL layer)."""

from __future__ import annotations

import datetime as dt
from unittest.mock import MagicMock

from infrastructure.idempotent_store import (
    DEFAULT_DURABLE_TTL_SECONDS,
    DEFAULT_TTL_SECONDS,
    ClaimResult,
    IdempotentStore,
    PostgresProcessedEvents,
)
from tests.fakes import FakeDbConnection


def test_memory_claim_lifecycle():
    store = IdempotentStore()
    assert store.claim("e1", "t") is ClaimResult.CLAIMED
    assert store.claim("e1", "t") is ClaimResult.IN_FLIGHT  # second consumer loses
    store.release("e1")
    assert store.claim("e1", "t") is ClaimResult.CLAIMED  # retry after release
    store.mark_processed("e1", "t")
    assert store.claim("e1", "t") is ClaimResult.ALREADY_PROCESSED


def test_expired_memory_claim_can_be_taken_over():
    store = IdempotentStore(claim_lease_seconds=0)
    assert store.claim("e2") is ClaimResult.CLAIMED
    assert store.claim("e2") is ClaimResult.CLAIMED


def test_durable_ttl_is_longer_and_separate_from_memory_ttl():
    assert DEFAULT_DURABLE_TTL_SECONDS == 7 * 24 * 3600
    assert DEFAULT_DURABLE_TTL_SECONDS > DEFAULT_TTL_SECONDS
    durable = MagicMock()
    durable.contains.return_value = False
    durable.claim.return_value = ClaimResult.CLAIMED
    store = IdempotentStore(durable=durable)
    store.contains("e3")
    store.claim("e3", "cv.uploaded")
    assert durable.contains.call_args.args[1] == DEFAULT_DURABLE_TTL_SECONDS
    assert durable.claim.call_args.args[2] == DEFAULT_DURABLE_TTL_SECONDS


def test_postgres_claim_is_one_atomic_upsert_returning():
    conn = FakeDbConnection(rows=[("ai-service:e4",)])
    pg = PostgresProcessedEvents(connection_factory=conn.factory())
    assert pg.claim("e4", "cv.uploaded", 3600, 60) is ClaimResult.CLAIMED

    (sql, params), = conn.executed
    assert "INSERT INTO processed_events" in sql
    assert "ON CONFLICT (event_id) DO UPDATE" in sql
    assert "RETURNING event_id" in sql
    assert "claim_expires_at" in sql
    assert params[0] == "ai-service:e4"
    assert conn.commits == 1


def test_postgres_claim_distinguishes_processed_from_in_flight():
    processed = FakeDbConnection(rows=[None, (None,)])
    pg = PostgresProcessedEvents(connection_factory=processed.factory())
    assert pg.claim("e5", "t", 3600, 60) is ClaimResult.ALREADY_PROCESSED

    live = FakeDbConnection(rows=[None, (dt.datetime.now(dt.timezone.utc),)])
    pg = PostgresProcessedEvents(connection_factory=live.factory())
    assert pg.claim("e5", "t", 3600, 60) is ClaimResult.IN_FLIGHT


def test_postgres_release_and_mark_only_touch_ai_service_keys():
    conn = FakeDbConnection()
    pg = PostgresProcessedEvents(connection_factory=conn.factory())
    pg.release("e6")
    pg.mark_processed("e6", "cv.uploaded")
    delete_sql, delete_params = conn.statements("DELETE")[0]
    assert "claim_expires_at IS NOT NULL" in delete_sql  # never deletes a completed mark
    assert delete_params == ("ai-service:e6",)
    mark_sql, _ = conn.statements("INSERT")[0]
    assert "claim_expires_at = NULL" in mark_sql
