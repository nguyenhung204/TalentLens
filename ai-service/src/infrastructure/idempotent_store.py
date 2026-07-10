"""Idempotent event processing store with TTL-based cleanup.

Provides an in-memory store that tracks processed event IDs to prevent
duplicate processing from Kafka's at-least-once delivery guarantee.
Event IDs are stored with timestamps and cleaned up periodically
to prevent unbounded memory growth.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Optional

logger = logging.getLogger(__name__)

# Default TTL: 1 hour (in seconds)
DEFAULT_TTL_SECONDS = 3600

# Default cleanup interval: 5 minutes (in seconds)
DEFAULT_CLEANUP_INTERVAL_SECONDS = 300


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
    ) -> None:
        """Initialize the idempotent store.

        Args:
            ttl_seconds: How long to keep event IDs before they expire.
            cleanup_interval_seconds: How often to run cleanup of expired entries.
        """
        self._ttl_seconds = ttl_seconds
        self._cleanup_interval_seconds = cleanup_interval_seconds
        self._store: dict[str, float] = {}
        self._lock = threading.Lock()
        self._cleanup_thread: Optional[threading.Thread] = None
        self._running = False

    def start(self) -> None:
        """Start the background cleanup thread."""
        if self._running:
            return
        self._running = True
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
            if event_id not in self._store:
                return False
            # Check if it's expired
            stored_at = self._store[event_id]
            if time.time() - stored_at > self._ttl_seconds:
                # Expired, remove it
                del self._store[event_id]
                return False
            return True

    def mark_processed(self, event_id: str) -> None:
        """Mark an event_id as processed.

        Args:
            event_id: The unique event identifier to mark as processed.
        """
        with self._lock:
            self._store[event_id] = time.time()

    def size(self) -> int:
        """Return the current number of stored event IDs."""
        with self._lock:
            return len(self._store)

    def _cleanup_loop(self) -> None:
        """Background loop that periodically removes expired entries."""
        while self._running:
            time.sleep(self._cleanup_interval_seconds)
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
