"""Persistence layer for CV analysis results."""

from __future__ import annotations

import json
import logging
import os
import threading
from collections import OrderedDict
from dataclasses import asdict

from .models import AnalysisResult

logger = logging.getLogger(__name__)

# The in-memory copy is only a read-through convenience (PostgreSQL is the
# source of truth for the API Gateway); bound it so a long-running process
# analysing thousands of CVs does not grow without limit.
DEFAULT_CACHE_MAX_ENTRIES = int(os.environ.get("ANALYSIS_REPOSITORY_CACHE_MAX", "512"))

# Attempts per persist: the second runs on a fresh pooled connection.
PERSIST_ATTEMPTS = 2


class AnalysisRepository:
    """Persists and retrieves CV analysis results.

    Uses a bounded (LRU) in-memory cache keyed by (user_id, file_id, language).
    Optionally syncs to PostgreSQL for API Gateway reads through the shared,
    self-healing connection pool.
    """

    def __init__(self, max_cache_entries: int | None = None) -> None:
        self._storage: OrderedDict[tuple[str, str, str], AnalysisResult] = OrderedDict()
        self._max_cache_entries = max(
            2, int(max_cache_entries or DEFAULT_CACHE_MAX_ENTRIES)
        )
        self._lock = threading.Lock()
        self._pg_pool = None
        self._init_pg()

    def _cache_put(self, key: tuple[str, str, str], value: AnalysisResult) -> None:
        with self._lock:
            self._storage.pop(key, None)
            self._storage[key] = value
            while len(self._storage) > self._max_cache_entries:
                self._storage.popitem(last=False)

    def _init_pg(self) -> None:
        """Initialize PostgreSQL connection if DATABASE_URL is available."""
        if os.environ.get("ANALYSIS_REPOSITORY_PERSIST", "true").lower() in {
            "0",
            "false",
            "no",
            "off",
        }:
            logger.debug("AnalysisRepository PostgreSQL persistence is disabled")
            return

        try:
            import psycopg2  # noqa: F401
            from infrastructure.db_pool import get_pool

            # Pool with min=0: no connection at startup (PostgreSQL may still be
            # starting); connections are opened on demand and broken ones are
            # replaced, so a DB restart no longer disables persistence forever.
            self._pg_pool = get_pool()
            logger.info("AnalysisRepository using pooled PostgreSQL persistence")
        except ImportError:
            logger.warning("psycopg2 not installed, using in-memory only")
        except Exception as e:
            logger.warning(f"PostgreSQL pool unavailable, using in-memory only: {e}")

    def store(
        self,
        user_id: str,
        file_id: str,
        result_en: AnalysisResult,
        result_vi: AnalysisResult,
    ) -> None:
        """Persist both language versions of an analysis result."""
        self._cache_put((user_id, file_id, "en"), result_en)
        self._cache_put((user_id, file_id, "vi"), result_vi)

        # Sync to PostgreSQL
        self._persist_to_pg(user_id, file_id, "en", result_en)
        self._persist_to_pg(user_id, file_id, "vi", result_vi)

    def _persist_to_pg(
        self, user_id: str, file_id: str, language: str, result: AnalysisResult
    ) -> None:
        """Write analysis result to PostgreSQL for API Gateway reads."""
        if not self._pg_pool:
            return

        data = json.dumps(asdict(result), default=str)
        import psycopg2
        from psycopg2.pool import PoolError

        from infrastructure.db_pool import pooled_connection

        # One retry on a fresh connection covers a pooled connection that died
        # while idle (PostgreSQL restart / network blip) and a brief pool
        # exhaustion. If the database is still unavailable the error is
        # raised: the result must not be silently dropped (the caller — e.g.
        # the Kafka consumer — retries the whole event).
        for attempt in range(1, PERSIST_ATTEMPTS + 1):
            try:
                with pooled_connection() as conn:
                    with conn.cursor() as cursor:
                        cursor.execute(
                            """INSERT INTO cv_analysis_results (user_id, file_id, language, analysis_data)
                               VALUES (%s, %s, %s, %s::jsonb)
                               ON CONFLICT (user_id, file_id, language)
                               DO UPDATE SET analysis_data = EXCLUDED.analysis_data, created_at = NOW()""",
                            (user_id, file_id, language, data),
                        )
                    conn.commit()
                logger.debug(f"Persisted analysis to PG: {user_id}/{file_id}/{language}")
                return
            except (psycopg2.OperationalError, psycopg2.InterfaceError, PoolError) as e:
                if attempt < PERSIST_ATTEMPTS:
                    logger.warning(f"PostgreSQL unavailable, retrying analysis persist: {e}")
                    continue
                logger.error(f"Failed to persist analysis to PostgreSQL (transient): {e}")
                raise
            except Exception as e:
                # Data/programming errors: retrying cannot help.
                logger.error(f"Failed to persist analysis to PostgreSQL: {e}")
                return

    def get(
        self,
        user_id: str,
        file_id: str,
        language: str = "en",
    ) -> AnalysisResult | None:
        """Retrieve an analysis result by user, file, and language."""
        key = (user_id, file_id, language)
        with self._lock:
            value = self._storage.get(key)
            if value is not None:
                self._storage.move_to_end(key)
            return value

    def delete_by_file(self, user_id: str, file_id: str) -> None:
        """Remove both language versions for a given user and file."""
        with self._lock:
            self._storage.pop((user_id, file_id, "en"), None)
            self._storage.pop((user_id, file_id, "vi"), None)

    def exists(self, user_id: str, file_id: str) -> bool:
        """Return True if any language version exists for the user/file pair."""
        with self._lock:
            return (
                (user_id, file_id, "en") in self._storage
                or (user_id, file_id, "vi") in self._storage
            )
