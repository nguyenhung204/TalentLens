"""Failure classification for Kafka message handling.

Handlers signal *how* a record failed; the consumer decides what to do:

- :class:`PermanentMessageError` — the record can never succeed (bad payload,
  missing fields). It is dead-lettered immediately and its offset committed.
- Anything else raised by a handler is retried with backoff and dead-lettered
  once the attempts run out. :func:`is_transient_error` tells handlers which
  failures are infrastructure blips (DB, Kafka, MinIO, network, LLM 429 /
  timeout / lane full) that must be raised instead of being turned into a
  business ``*.failed`` event.

Kept dependency-light (stdlib only at import time) because the integrity and
rich-media worker images ship a minimal subset of ``src/``.
"""

from __future__ import annotations

# FailureClassification values (cv_analysis.llm_client) that mean "try again
# later" rather than "this input is bad". Compared by value so the slim worker
# images never need the LLM client package.
TRANSIENT_LLM_CLASSIFICATIONS = frozenset(
    {"rate_limit_exhausted", "quota_exhausted", "transient_infra_error", "lane_saturated"}
)

# Guard against pathological exception chains (``raise X from Y`` loops).
_MAX_CAUSE_DEPTH = 8


class PermanentMessageError(Exception):
    """The record can never be processed; dead-letter it now."""


class TransientHandlerError(RuntimeError):
    """Infrastructure failure; the consumer must retry (then dead-letter)."""


def _is_transient_single(exc: BaseException) -> bool:
    if isinstance(exc, PermanentMessageError):
        return False
    if isinstance(exc, (TransientHandlerError, ConnectionError, TimeoutError)):
        return True

    classification = getattr(exc, "classification", None)
    value = getattr(classification, "value", classification)
    if isinstance(value, str) and value in TRANSIENT_LLM_CLASSIFICATIONS:
        return True

    # Single source for "temporary DB failure" (shared with business code
    # that must not swallow it, e.g. CV analysis V2 -> V1 fallback).
    from infrastructure.connection_config import is_transient_db_error

    if is_transient_db_error(exc):
        return True

    try:
        from kafka.errors import KafkaError

        if isinstance(exc, KafkaError):
            return True
    except ImportError:  # pragma: no cover
        pass

    try:
        # MinIO talks HTTP through urllib3: connection resets, DNS failures
        # and read timeouts all derive from urllib3's HTTPError.
        from urllib3.exceptions import HTTPError as Urllib3HTTPError

        if isinstance(exc, Urllib3HTTPError):
            return True
    except ImportError:  # pragma: no cover
        pass

    try:
        from minio.error import ServerError

        if isinstance(exc, ServerError):  # MinIO 5xx
            return True
    except ImportError:  # pragma: no cover
        pass

    return False


def is_transient_error(exc: BaseException) -> bool:
    """True when ``exc`` (or anything in its cause chain) is retryable."""
    current: BaseException | None = exc
    depth = 0
    while current is not None and depth < _MAX_CAUSE_DEPTH:
        if isinstance(current, PermanentMessageError):
            return False
        if _is_transient_single(current):
            return True
        current = current.__cause__ or current.__context__
        depth += 1
    return False
