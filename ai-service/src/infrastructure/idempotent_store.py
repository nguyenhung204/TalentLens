"""Idempotent event processing store with TTL-based cleanup.

Provides an in-memory store that tracks processed event IDs to prevent
duplicate processing from Kafka's at-least-once delivery guarantee.
Event IDs are stored with timestamps and cleaned up periodically
to prevent unbounded memory growth.

``create_idempotent_store()`` adds a durable PostgreSQL layer (the shared
``processed_events`` table the API Gateway already uses, keys namespaced with
``ai-service:``) so a restart does not forget which events were handled. The
in-memory map stays as the fast path and as the fallback when PostgreSQL is
unavailable.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

# Default TTL: 1 hour (in seconds)
DEFAULT_TTL_SECONDS = 3600

# Default cleanup interval: 5 minutes (in seconds)
DEFAULT_CLEANUP_INTERVAL_SECONDS = 300


# Namespace inside the shared processed_events table so ai-service never
# skips an event only because another consumer (API Gateway) handled it.
DURABLE_KEY_PREFIX = "ai-service:"


class PostgresProcessedEvents:
    """Durable processed-event marks in the shared ``processed_events`` table."""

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
                    "AND processed_at > NOW() - (%s * INTERVAL '1 second')",
                    (self._key(event_id), float(ttl_seconds)),
                )
                return cur.fetchone() is not None

    def mark_processed(self, event_id: str, topic: str = "") -> None:
        with self._connection_factory() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO processed_events (event_id, topic, processed_at) "
                    "VALUES (%s, %s, NOW()) "
                    "ON CONFLICT (event_id) DO UPDATE SET processed_at = NOW()",
                    (self._key(event_id), topic or "ai-service"),
                )
            conn.commit()


class IdempotentStore:
    """Thread-safe in-memory store for tracking processed event IDs.

    Uses a dictionary mapping event_id -> timestamp to track which events
    have already been processed. Entries older than the configured TTL
    are periodically cleaned up by a background thread.

    This handles duplicate events from Kafka's at-least-once delivery guarantee:
    before executing business logic, check the event_id against this store.
    If already present, skip processing.
    """

    def __init__(
        self,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        cleanup_interval_seconds: float = DEFAULT_CLEANUP_INTERVAL_SECONDS,
        durable: PostgresProcessedEvents | None = None,
    ) -> None:
        """Initialize the idempotent store.

        Args:
            ttl_seconds: How long to keep event IDs before they expire.
            cleanup_interval_seconds: How often to run cleanup of expired entries.
            durable: Optional PostgreSQL layer consulted on memory misses and
                written on every mark; failures degrade to memory-only.
        """
        self._ttl_seconds = ttl_seconds
        self._cleanup_interval_seconds = cleanup_interval_seconds
        self._store: dict[str, float] = {}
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

    def contains(self, event_id: str) -> bool:
        """Check if an event_id has already been processed.

        Args:
            event_id: The unique event identifier to check.

        Returns:
            True if the event was already processed and hasn't expired.
        """
        with self._lock:
            stored_at = self._store.get(event_id)
            if stored_at is not None:
                if time.time() - stored_at <= self._ttl_seconds:
                    return True
                # Expired, remove it
                del self._store[event_id]
        if self._durable is None:
            return False
        try:
            found = self._durable.contains(event_id, self._ttl_seconds)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Durable idempotency lookup failed (memory only): %s", exc)
            return False
        if found:
            with self._lock:
                self._store[event_id] = time.time()
        return found

    def mark_processed(self, event_id: str, topic: str = "") -> None:
        """Mark an event_id as processed.

        Args:
            event_id: The unique event identifier to mark as processed.
            topic: Source topic (recorded in the durable layer).
        """
        with self._lock:
            self._store[event_id] = time.time()
        if self._durable is not None:
            try:
                self._durable.mark_processed(event_id, topic)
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
        expired_keys: list[str] = []

        with self._lock:
            for event_id, stored_at in self._store.items():
                if now - stored_at > self._ttl_seconds:
                    expired_keys.append(event_id)

            for key in expired_keys:
                del self._store[key]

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
