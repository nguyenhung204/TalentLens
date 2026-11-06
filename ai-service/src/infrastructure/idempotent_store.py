"""Idempotent event processing store: atomic claims + TTL-based cleanup.

Prevents duplicate processing under Kafka's at-least-once delivery.

``claim()`` → process → ``mark_processed()`` (or ``release()`` on a retryable
failure) is the consumer protocol. With the durable PostgreSQL layer (the
shared ``processed_events`` table the API Gateway already uses, keys
namespaced with ``ai-service:``) a claim is a single atomic
``INSERT … ON CONFLICT … RETURNING``: two consumers that receive the same event
never both run it, and a restart does not forget which events were handled.

Two TTLs on purpose: the in-memory map is only a hot cache (short TTL, bounded
memory); the durable marks must outlive Kafka redelivery windows, so they use
a much longer TTL. A claim also carries a lease so a crashed worker's claim
expires and the event can be taken over, and a random ``claim_token``
(migration 41): ``release`` / ``mark_processed`` only act while the row still
carries this worker's token, so a worker whose lease expired cannot drop or
finish a claim another worker took over.

If PostgreSQL is unavailable a claim answers IN_FLIGHT (the consumer re-polls
later) instead of falling back to a process-local claim, which another replica
could not see. Lookups and completion marks still degrade to memory (logged).
"""

from __future__ import annotations

import logging
import os
import threading
import time
import uuid
from enum import Enum
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

# In-memory hot cache TTL: 1 hour (seconds).
DEFAULT_TTL_SECONDS = 3600

# Durable processed marks: 7 days — Kafka's default log retention — so any
# redelivered or replayed event is still recognised.
DEFAULT_DURABLE_TTL_SECONDS = 7 * 24 * 3600

# Claim lease: must exceed the slowest handler (CV analysis under provider rate
# limits, bounded by the consumer's 15-minute max poll interval) so a live
# claim is never taken over mid-run; a crashed worker's claim frees after it.
DEFAULT_CLAIM_LEASE_SECONDS = 20 * 60

# Default cleanup interval: 5 minutes (in seconds)
DEFAULT_CLEANUP_INTERVAL_SECONDS = 300


# Namespace inside the shared processed_events table so ai-service never
# skips an event only because another consumer (API Gateway) handled it.
DURABLE_KEY_PREFIX = "ai-service:"


class ClaimResult(str, Enum):
    """Outcome of :meth:`IdempotentStore.claim`."""

    CLAIMED = "claimed"  # this consumer owns the event; process it
    ALREADY_PROCESSED = "already_processed"  # done before; skip + commit
    IN_FLIGHT = "in_flight"  # another worker holds a live claim; retry later


class PostgresProcessedEvents:
    """Durable processed-event marks in the shared ``processed_events`` table.

    A row with ``claim_expires_at IS NULL`` is a completed mark (the API
    Gateway's rows always look like that); a non-null value is a live claim
    lease (migration 36) owned by ``claim_token`` (migration 41). Claiming is
    one atomic statement, so two consumers that receive the same event
    (rebalance, replica overlap) never both run it.
    """

    def __init__(
        self,
        connection_factory: Callable[[], Any] | None = None,
        key_prefix: str = DURABLE_KEY_PREFIX,
    ) -> None:
        self._key_prefix = key_prefix
        if connection_factory is None:
            from infrastructure.db_pool import pooled_connection

            connection_factory = pooled_connection
        self._connection_factory = connection_factory

    def _key(self, event_id: str) -> str:
        return f"{self._key_prefix}{event_id}"[:255]

    def contains(self, event_id: str, ttl_seconds: float) -> bool:
        with self._connection_factory() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT 1 FROM processed_events WHERE event_id = %s "
                    "AND claim_expires_at IS NULL "
                    "AND processed_at > NOW() - (%s * INTERVAL '1 second')",
                    (self._key(event_id), float(ttl_seconds)),
                )
                return cur.fetchone() is not None

    def claim(
        self,
        event_id: str,
        topic: str,
        ttl_seconds: float,
        lease_seconds: float,
        token: str,
    ) -> ClaimResult:
        """Insert a claim owned by ``token``, or take over an expired claim / mark."""
        key = self._key(event_id)
        with self._connection_factory() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO processed_events "
                    "(event_id, topic, processed_at, claim_expires_at, claim_token) "
                    "VALUES (%s, %s, NOW(), NOW() + (%s * INTERVAL '1 second'), %s) "
                    "ON CONFLICT (event_id) DO UPDATE SET "
                    "topic = EXCLUDED.topic, processed_at = EXCLUDED.processed_at, "
                    "claim_expires_at = EXCLUDED.claim_expires_at, "
                    "claim_token = EXCLUDED.claim_token "
                    "WHERE (processed_events.claim_expires_at IS NOT NULL "
                    "       AND processed_events.claim_expires_at < NOW()) "
                    "   OR (processed_events.claim_expires_at IS NULL "
                    "       AND processed_events.processed_at < NOW() - (%s * INTERVAL '1 second')) "
                    "RETURNING event_id",
                    (key, topic or "ai-service", float(lease_seconds), token, float(ttl_seconds)),
                )
                claimed = cur.fetchone() is not None
                state = None
                if not claimed:
                    cur.execute(
                        "SELECT claim_expires_at FROM processed_events WHERE event_id = %s",
                        (key,),
                    )
                    state = cur.fetchone()
            conn.commit()
        if claimed:
            return ClaimResult.CLAIMED
        if state is not None and state[0] is None:
            return ClaimResult.ALREADY_PROCESSED
        # Live claim elsewhere (or the row vanished between the two reads).
        return ClaimResult.IN_FLIGHT

    def mark_processed(self, event_id: str, topic: str = "", token: str | None = None) -> None:
        """Complete the caller's claim; never overwrite another worker's live claim.

        Matches when the row still carries ``token``, holds no live claim, or is
        missing. ``token=None`` (no claim held, e.g. a deferred dead-letter)
        only matches the last two.
        """
        with self._connection_factory() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO processed_events "
                    "(event_id, topic, processed_at, claim_expires_at, claim_token) "
                    "VALUES (%s, %s, NOW(), NULL, NULL) "
                    "ON CONFLICT (event_id) DO UPDATE SET processed_at = NOW(), "
                    "claim_expires_at = NULL, claim_token = NULL "
                    "WHERE processed_events.claim_token = %s "
                    "   OR processed_events.claim_expires_at IS NULL "
                    "   OR processed_events.claim_expires_at < NOW()",
                    (self._key(event_id), topic or "ai-service", token),
                )
            conn.commit()

    def release(self, event_id: str, token: str) -> None:
        """Drop the caller's unfinished claim so the retry can claim again."""
        with self._connection_factory() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM processed_events WHERE event_id = %s "
                    "AND claim_expires_at IS NOT NULL AND claim_token = %s",
                    (self._key(event_id), token),
                )
            conn.commit()


class IdempotentStore:
    """Thread-safe store of processed / in-flight event IDs.

    The memory map ``event_id -> timestamp`` is the fast path for processed
    events; ``_in_flight`` holds this process's live claims. Expired entries
    are removed periodically by a background thread.
    """

    def __init__(
        self,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        cleanup_interval_seconds: float = DEFAULT_CLEANUP_INTERVAL_SECONDS,
        durable: PostgresProcessedEvents | None = None,
        durable_ttl_seconds: float = DEFAULT_DURABLE_TTL_SECONDS,
        claim_lease_seconds: float = DEFAULT_CLAIM_LEASE_SECONDS,
    ) -> None:
        """Initialize the idempotent store.

        Args:
            ttl_seconds: How long the in-memory cache keeps event IDs.
            cleanup_interval_seconds: How often to run cleanup of expired entries.
            durable: Optional PostgreSQL layer (authoritative claims/marks);
                failures degrade to memory-only.
            durable_ttl_seconds: How long durable processed marks count.
            claim_lease_seconds: How long a claim blocks other consumers.
        """
        self._ttl_seconds = ttl_seconds
        self._durable_ttl_seconds = durable_ttl_seconds
        self._claim_lease_seconds = claim_lease_seconds
        self._cleanup_interval_seconds = cleanup_interval_seconds
        self._store: dict[str, float] = {}
        self._in_flight: dict[str, float] = {}  # event_id -> lease expiry (monotonic)
        self._claim_tokens: dict[str, str] = {}  # event_id -> this worker's durable token
        self._lock = threading.Lock()
        self._cleanup_thread: Optional[threading.Thread] = None
        self._running = False
        self._durable = durable
        self._stop_event = threading.Event()

    def start(self) -> None:
        """Start the background cleanup thread."""
        if self._running:
            return
        self._running = True
        self._stop_event.clear()
        self._cleanup_thread = threading.Thread(
            target=self._cleanup_loop,
            daemon=True,
            name="idempotent-store-cleanup",
        )
        self._cleanup_thread.start()
        logger.info(
            f"IdempotentStore started (ttl={self._ttl_seconds}s, "
            f"durable_ttl={self._durable_ttl_seconds}s, "
            f"cleanup_interval={self._cleanup_interval_seconds}s)"
        )

    def stop(self) -> None:
        """Stop the background cleanup thread."""
        self._running = False
        self._stop_event.set()
        if self._cleanup_thread is not None:
            self._cleanup_thread.join(timeout=5.0)
            self._cleanup_thread = None
        logger.info("IdempotentStore stopped")

    def _memory_contains(self, event_id: str) -> bool:
        with self._lock:
            stored_at = self._store.get(event_id)
            if stored_at is None:
                return False
            if time.time() - stored_at <= self._ttl_seconds:
                return True
            del self._store[event_id]
            return False

    def contains(self, event_id: str) -> bool:
        """Check if an event_id has already been processed.

        Args:
            event_id: The unique event identifier to check.

        Returns:
            True if the event was already processed and hasn't expired.
        """
        if self._memory_contains(event_id):
            return True
        if self._durable is None:
            return False
        try:
            found = self._durable.contains(event_id, self._durable_ttl_seconds)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Durable idempotency lookup failed (memory only): %s", exc)
            return False
        if found:
            with self._lock:
                self._store[event_id] = time.time()
        return found

    def _memory_claim(self, event_id: str) -> ClaimResult:
        now = time.monotonic()
        with self._lock:
            expires_at = self._in_flight.get(event_id)
            if expires_at is not None and expires_at > now:
                return ClaimResult.IN_FLIGHT
            self._in_flight[event_id] = now + self._claim_lease_seconds
            return ClaimResult.CLAIMED

    def claim(self, event_id: str, topic: str = "") -> ClaimResult:
        """Atomically take ownership of ``event_id`` before processing it."""
        if self._memory_contains(event_id):
            return ClaimResult.ALREADY_PROCESSED
        if self._durable is None:
            return self._memory_claim(event_id)
        token = uuid.uuid4().hex
        try:
            result = self._durable.claim(
                event_id, topic, self._durable_ttl_seconds, self._claim_lease_seconds, token
            )
        except Exception as exc:  # noqa: BLE001
            # A process-local claim is invisible to other replicas, so two of
            # them could both run the event. Report busy; the consumer re-polls.
            logger.warning(
                "Durable idempotency claim failed for %s (retrying later): %s", event_id, exc
            )
            return ClaimResult.IN_FLIGHT
        with self._lock:
            if result is ClaimResult.ALREADY_PROCESSED:
                self._store[event_id] = time.time()
            elif result is ClaimResult.CLAIMED:
                self._in_flight[event_id] = time.monotonic() + self._claim_lease_seconds
                self._claim_tokens[event_id] = token
        return result

    def release(self, event_id: str) -> None:
        """Give up a claim after a retryable failure so the retry can claim it."""
        with self._lock:
            self._in_flight.pop(event_id, None)
            token = self._claim_tokens.pop(event_id, None)
        if self._durable is None or token is None:
            return
        try:
            self._durable.release(event_id, token)
        except Exception as exc:  # noqa: BLE001
            # The lease still expires on its own; the retry is only delayed.
            logger.warning("Durable claim release failed for %s: %s", event_id, exc)

    def mark_processed(self, event_id: str, topic: str = "") -> None:
        """Mark an event_id as processed (completes a claim).

        Args:
            event_id: The unique event identifier to mark as processed.
            topic: Source topic (recorded in the durable layer).
        """
        with self._lock:
            self._in_flight.pop(event_id, None)
            token = self._claim_tokens.pop(event_id, None)
            self._store[event_id] = time.time()
        if self._durable is not None:
            try:
                self._durable.mark_processed(event_id, topic, token)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Durable idempotency mark failed for %s (memory only): %s",
                    event_id,
                    exc,
                )

    def size(self) -> int:
        """Return the current number of stored event IDs."""
        with self._lock:
            return len(self._store)

    def _cleanup_loop(self) -> None:
        """Background loop that periodically removes expired entries."""
        while self._running:
            self._stop_event.wait(self._cleanup_interval_seconds)
            if not self._running:
                break
            self._cleanup_expired()

    def _cleanup_expired(self) -> None:
        """Remove all entries older than the TTL."""
        now = time.time()
        now_monotonic = time.monotonic()
        expired_keys: list[str] = []

        with self._lock:
            for event_id, stored_at in self._store.items():
                if now - stored_at > self._ttl_seconds:
                    expired_keys.append(event_id)

            for key in expired_keys:
                del self._store[key]

            for event_id in [k for k, exp in self._in_flight.items() if exp <= now_monotonic]:
                del self._in_flight[event_id]
                self._claim_tokens.pop(event_id, None)

        if expired_keys:
            logger.debug(f"Cleaned up {len(expired_keys)} expired event IDs")

    def shutdown(self) -> None:
        """Alias for stop() to match ServiceRegistry shutdown convention."""
        self.stop()


def create_idempotent_store() -> IdempotentStore:
    """Memory store + durable PostgreSQL layer when the DB is configured.

    ``IDEMPOTENT_STORE_BACKEND=memory`` forces the in-memory store.
    """
    backend = os.environ.get("IDEMPOTENT_STORE_BACKEND", "postgres").strip().lower()
    db_configured = bool(
        os.environ.get("DATABASE_URL", "").strip() or os.environ.get("DB_HOST", "").strip()
    )
    durable: PostgresProcessedEvents | None = None
    if backend != "memory" and db_configured:
        try:
            import psycopg2  # noqa: F401

            durable = PostgresProcessedEvents()
            logger.info("IdempotentStore: durable PostgreSQL layer enabled")
        except Exception as exc:  # noqa: BLE001
            logger.warning("IdempotentStore: PostgreSQL layer unavailable (%s)", exc)
    return IdempotentStore(durable=durable)
