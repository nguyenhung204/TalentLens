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
    assert pg.claim("e4", "cv.uploaded", 3600, 60, "tok-4") is ClaimResult.CLAIMED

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
    assert pg.claim("e5", "t", 3600, 60, "tok-5") is ClaimResult.ALREADY_PROCESSED

    live = FakeDbConnection(rows=[None, (dt.datetime.now(dt.timezone.utc),)])
    pg = PostgresProcessedEvents(connection_factory=live.factory())
    assert pg.claim("e5", "t", 3600, 60, "tok-5") is ClaimResult.IN_FLIGHT


def test_postgres_release_and_mark_only_touch_ai_service_keys():
    conn = FakeDbConnection()
    pg = PostgresProcessedEvents(connection_factory=conn.factory())
    pg.release("e6", "tok-6")
    pg.mark_processed("e6", "cv.uploaded", "tok-6")
    delete_sql, delete_params = conn.statements("DELETE")[0]
    assert "claim_expires_at IS NOT NULL" in delete_sql  # never deletes a completed mark
    assert delete_params == ("ai-service:e6", "tok-6")
    mark_sql, mark_params = conn.statements("INSERT")[0]
    assert "claim_expires_at = NULL" in mark_sql
    assert mark_params == ("ai-service:e6", "cv.uploaded", "tok-6")


def test_postgres_claim_writes_the_owner_token():
    conn = FakeDbConnection(rows=[("ai-service:e7",)])
    pg = PostgresProcessedEvents(connection_factory=conn.factory())
    assert pg.claim("e7", "t", 3600, 60, "tok-7") is ClaimResult.CLAIMED
    (sql, params), = conn.executed
    assert "claim_token = EXCLUDED.claim_token" in sql
    assert "tok-7" in params


def test_postgres_release_and_mark_never_touch_another_owners_claim():
    conn = FakeDbConnection()
    pg = PostgresProcessedEvents(connection_factory=conn.factory())
    pg.release("e8", "tok-8")
    pg.mark_processed("e8", "t", None)
    delete_sql, _ = conn.statements("DELETE")[0]
    assert "claim_token = %s" in delete_sql
    mark_sql, mark_params = conn.statements("INSERT")[0]
    # Update only our own claim, a completed mark, or an expired lease.
    assert "WHERE processed_events.claim_token = %s" in mark_sql
    assert "processed_events.claim_expires_at < NOW()" in mark_sql
    assert mark_params[-1] is None


def test_store_passes_its_claim_token_to_release_and_mark():
    durable = MagicMock()
    durable.claim.return_value = ClaimResult.CLAIMED
    store = IdempotentStore(durable=durable)

    assert store.claim("e9", "t") is ClaimResult.CLAIMED
    token = durable.claim.call_args.args[4]
    assert token
    store.release("e9")
    durable.release.assert_called_once_with("e9", token)

    assert store.claim("e9", "t") is ClaimResult.CLAIMED
    second = durable.claim.call_args.args[4]
    assert second != token  # a fresh owner per claim
    store.mark_processed("e9", "t")
    durable.mark_processed.assert_called_once_with("e9", "t", second)


def test_store_release_without_a_durable_claim_touches_nothing():
    durable = MagicMock()
    store = IdempotentStore(durable=durable)
    store.release("never-claimed")
    durable.release.assert_not_called()


def test_durable_claim_error_reports_in_flight_not_a_local_claim():
    durable = MagicMock()
    durable.claim.side_effect = RuntimeError("db down")
    store = IdempotentStore(durable=durable)
    assert store.claim("e10", "t") is ClaimResult.IN_FLIGHT
    assert store.claim("e10", "t") is ClaimResult.IN_FLIGHT  # no memory claim was taken
    durable.claim.side_effect = None
    durable.claim.return_value = ClaimResult.CLAIMED
    assert store.claim("e10", "t") is ClaimResult.CLAIMED  # DB back: normal claim
