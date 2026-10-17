"""Single source of PostgreSQL / MinIO connection settings for ai-service.

Stdlib-only at import time (``psycopg2`` is imported lazily inside
``db_connect``) so the slim worker images can copy just this file next to
``infrastructure/__init__.py``. Secrets have no in-code default: a missing
variable fails with an error that names it.
"""

from __future__ import annotations

import os
from typing import Any
from urllib.parse import quote


def required_env(name: str) -> str:
    """Return a non-empty env value or raise ``RuntimeError`` naming ``name``."""
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} is required (no in-code default for credentials)")
    return value


def database_dsn() -> str:
    """DATABASE_URL, else DSN built from DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD."""
    url = os.environ.get("DATABASE_URL", "").strip()
    if url:
        return url
    host = os.environ.get("DB_HOST", "localhost")
    port = os.environ.get("DB_PORT", "5432")
    name = os.environ.get("DB_NAME", "interview_platform")
    user = os.environ.get("DB_USER", "interview")
    password = os.environ.get("DB_PASSWORD", "")
    if not password:
        raise RuntimeError("DB_PASSWORD is required when DATABASE_URL is not set")
    return f"postgresql://{quote(user, safe='')}:{quote(password, safe='')}@{host}:{port}/{name}"


def db_connect_timeout() -> int:
    return int(os.environ.get("DB_CONNECT_TIMEOUT", "5"))


def db_connect(**kwargs: Any) -> Any:
    """Open one plain (non-pooled) psycopg2 connection from the shared config."""
    import psycopg2

    kwargs.setdefault("connect_timeout", db_connect_timeout())
    return psycopg2.connect(database_dsn(), **kwargs)


_MAX_CAUSE_DEPTH = 8


def is_transient_db_error(exc: BaseException) -> bool:
    """True for a temporary PostgreSQL failure anywhere in ``exc``'s cause chain.

    ``psycopg2.OperationalError`` (server down / restart / network),
    ``InterfaceError`` (connection already closed) and pool exhaustion
    (``PoolError``) are retryable later; SQL / data errors are not.
    """
    try:
        import psycopg2
        from psycopg2.pool import PoolError
    except ImportError:  # pragma: no cover - psycopg2 is a hard dependency
        return False
    transient = (psycopg2.OperationalError, psycopg2.InterfaceError, PoolError)
    current: BaseException | None = exc
    depth = 0
    while current is not None and depth < _MAX_CAUSE_DEPTH:
        if isinstance(current, transient):
            return True
        current = current.__cause__ or current.__context__
        depth += 1
    return False


def minio_credentials() -> tuple[str, str]:
    """``(MINIO_ACCESS_KEY, MINIO_SECRET_KEY)``; raises naming the missing one."""
    return required_env("MINIO_ACCESS_KEY"), required_env("MINIO_SECRET_KEY")


__all__ = [
    "database_dsn",
    "db_connect",
    "db_connect_timeout",
    "is_transient_db_error",
    "minio_credentials",
    "required_env",
]
