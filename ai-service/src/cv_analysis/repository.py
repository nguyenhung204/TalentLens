"""Persistence layer for CV analysis results."""

from __future__ import annotations

import json
import logging
import os
from dataclasses import asdict

from .models import AnalysisResult

logger = logging.getLogger(__name__)


class AnalysisRepository:
    """Persists and retrieves CV analysis results.

    Uses in-memory storage keyed by (user_id, file_id, language).
    Optionally syncs to PostgreSQL for API Gateway reads.
    """

    def __init__(self) -> None:
        self._storage: dict[tuple[str, str, str], AnalysisResult] = {}
        self._pg_pool = None
        self._init_pg()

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

        db_url = os.environ.get("DATABASE_URL")
        if not db_url:
            # Build from individual vars (same as API Gateway)
            host = os.environ.get("DB_HOST", "localhost")
            port = os.environ.get("DB_PORT", "5432")
            name = os.environ.get("DB_NAME", "interview_platform")
            user = os.environ.get("DB_USER", "interview")
            password = os.environ.get("DB_PASSWORD", "interview_secret")
            db_url = f"postgresql://{user}:{password}@{host}:{port}/{name}"

        try:
            import psycopg2
            # Never let an optional persistence integration hold up service
            # startup indefinitely when PostgreSQL is temporarily unavailable.
            self._pg_pool = psycopg2.connect(db_url, connect_timeout=5)
            self._pg_pool.autocommit = True
            logger.info("AnalysisRepository connected to PostgreSQL")
        except ImportError:
            logger.warning("psycopg2 not installed, using in-memory only")
        except Exception as e:
            logger.warning(f"PostgreSQL connection failed, using in-memory only: {e}")

    def store(
        self,
        user_id: str,
        file_id: str,
        result_en: AnalysisResult,
        result_vi: AnalysisResult,
    ) -> None:
        """Persist both language versions of an analysis result."""
        self._storage[(user_id, file_id, "en")] = result_en
        self._storage[(user_id, file_id, "vi")] = result_vi

        # Sync to PostgreSQL
        self._persist_to_pg(user_id, file_id, "en", result_en)
        self._persist_to_pg(user_id, file_id, "vi", result_vi)

    def _persist_to_pg(
        self, user_id: str, file_id: str, language: str, result: AnalysisResult
    ) -> None:
        """Write analysis result to PostgreSQL for API Gateway reads."""
        if not self._pg_pool:
            return

        try:
            data = json.dumps(asdict(result), default=str)
            cursor = self._pg_pool.cursor()
            cursor.execute(
                """INSERT INTO cv_analysis_results (user_id, file_id, language, analysis_data)
                   VALUES (%s, %s, %s, %s::jsonb)
                   ON CONFLICT (user_id, file_id, language)
                   DO UPDATE SET analysis_data = EXCLUDED.analysis_data, created_at = NOW()""",
                (user_id, file_id, language, data),
            )
            cursor.close()
            logger.debug(f"Persisted analysis to PG: {user_id}/{file_id}/{language}")
        except Exception as e:
            logger.error(f"Failed to persist analysis to PostgreSQL: {e}")

    def get(
        self,
        user_id: str,
        file_id: str,
        language: str = "en",
    ) -> AnalysisResult | None:
        """Retrieve an analysis result by user, file, and language."""
        return self._storage.get((user_id, file_id, language))

    def delete_by_file(self, user_id: str, file_id: str) -> None:
        """Remove both language versions for a given user and file."""
        self._storage.pop((user_id, file_id, "en"), None)
        self._storage.pop((user_id, file_id, "vi"), None)

    def exists(self, user_id: str, file_id: str) -> bool:
        """Return True if any language version exists for the user/file pair."""
        return (
            (user_id, file_id, "en") in self._storage
            or (user_id, file_id, "vi") in self._storage
        )
