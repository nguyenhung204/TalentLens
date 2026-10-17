"""Process-wide PostgreSQL connection pool with reconnect-on-failure.

One lazily created ``psycopg2.pool.ThreadedConnectionPool`` per process, built
from ``DATABASE_URL`` or the DB_* variables shared with the API Gateway.
``pooled_connection()`` hands out a connection, rolls back / discards it on
error, and drops broken connections so the next caller gets a fresh one —
replacing ad-hoc ``psycopg2.connect`` per call and never-reconnected singletons.
"""

from __future__ import annotations

import contextlib
import logging
import os
import threading
import time
from typing import Any, Iterator

logger = logging.getLogger(__name__)

_POOL: Any | None = None
_POOL_LOCK = threading.Lock()
# Signalled whenever a connection goes back to the pool.
_CONNECTION_RETURNED = threading.Condition()

# A burst (e.g. parallel CV analyzers + Kafka handlers) can briefly use every
# pooled connection. Wait this long for one to come back instead of failing
# the caller immediately; after it, PoolError surfaces (callers treat it as a
# transient, retryable failure).
POOL_ACQUIRE_TIMEOUT_SECONDS = 10.0
# Upper bound on one wait slice, so a missed notify only costs this much.
_POOL_WAIT_SLICE_SECONDS = 0.25


def database_dsn() -> str:
    """DATABASE_URL, else DSN built from DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD."""
    url = os.environ.get("DATABASE_URL", "").strip()
    if url:
        return url
    host = os.environ.get("DB_HOST", "localhost")
    port = os.environ.get("DB_PORT", "5432")
    name = os.environ.get("DB_NAME", "interview_platform")
    user = os.environ.get("DB_USER", "interview")
    # Secrets have no in-code default (compose passes POSTGRES_PASSWORD).
    password = os.environ.get("DB_PASSWORD", "")
    if not password:
        raise RuntimeError("DB_PASSWORD is required when DATABASE_URL is not set")
    return f"postgresql://{user}:{password}@{host}:{port}/{name}"


def get_pool() -> Any:
    """Create (once) and return the shared ThreadedConnectionPool."""
    global _POOL
    if _POOL is not None:
        return _POOL
    with _POOL_LOCK:
        if _POOL is None:
            from psycopg2.pool import ThreadedConnectionPool

            max_conn = max(1, int(os.environ.get("DB_POOL_MAX_CONNECTIONS", "8")))
            _POOL = ThreadedConnectionPool(
                0,
                max_conn,
                dsn=database_dsn(),
                connect_timeout=int(os.environ.get("DB_CONNECT_TIMEOUT", "5")),
            )
            logger.info("PostgreSQL connection pool ready (max=%d)", max_conn)
    return _POOL


def _is_broken(conn: Any) -> bool:
    return bool(getattr(conn, "closed", 0))


def _release(pool: Any, conn: Any, *, discard: bool) -> None:
    try:
        pool.putconn(conn, close=discard or _is_broken(conn))
    except Exception as exc:  # noqa: BLE001
        logger.debug("Returning pooled connection failed: %s", exc)
    finally:
        with _CONNECTION_RETURNED:
            _CONNECTION_RETURNED.notify()


def acquire_connection(pool: Any, timeout_seconds: float | None = None) -> Any:
    """``pool.getconn()`` that waits up to ``timeout_seconds`` when exhausted.

    Raises ``psycopg2.pool.PoolError`` once the wait is over.
    """
    from psycopg2.pool import PoolError

    timeout = POOL_ACQUIRE_TIMEOUT_SECONDS if timeout_seconds is None else timeout_seconds
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        try:
            return pool.getconn()
        except PoolError:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise PoolError(
                    f"connection pool exhausted (waited {timeout:.1f}s for a free connection)"
                )
            with _CONNECTION_RETURNED:
                _CONNECTION_RETURNED.wait(min(remaining, _POOL_WAIT_SLICE_SECONDS))


@contextlib.contextmanager
def pooled_connection() -> Iterator[Any]:
    """Borrow a connection; commit is the caller's job, errors roll back.

    Connections that raised a psycopg2 OperationalError/InterfaceError are
    discarded instead of returned, so a Postgres restart heals on next use.
    When every connection is in use it waits up to
    POOL_ACQUIRE_TIMEOUT_SECONDS, then raises PoolError (transient).
    """
    import psycopg2

    pool = get_pool()
    conn = acquire_connection(pool)
    discard = False
    try:
        yield conn
    except (psycopg2.OperationalError, psycopg2.InterfaceError):
        discard = True
        raise
    except Exception:
        try:
            if not _is_broken(conn):
                conn.rollback()
        except Exception:  # noqa: BLE001
            discard = True
        raise
    finally:
        if not discard and not _is_broken(conn):
            try:
                # Never hand a connection with an open transaction to the next user.
                conn.rollback()
            except Exception:  # noqa: BLE001
                discard = True
        _release(pool, conn, discard=discard)


class PooledConnection:
    """``psycopg2`` connection proxy whose ``close()`` returns it to the pool.

    Lets existing ``conn = connect(); try: ... finally: conn.close()`` call
    sites (e.g. ``db_connect`` callbacks) reuse pooled connections unchanged.
    """

    def __init__(self, pool: Any, conn: Any) -> None:
        self._pool = pool
        self._conn = conn
        self._released = False

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)

    def close(self) -> None:
        if self._released:
            return
        self._released = True
        discard = _is_broken(self._conn)
        if not discard:
            try:
                self._conn.rollback()  # no-op after commit; clears failed txns
            except Exception:  # noqa: BLE001
                discard = True
        _release(self._pool, self._conn, discard=discard)

    def __enter__(self) -> "PooledConnection":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()


def connect_pooled() -> Any:
    """Borrow a pooled connection with ``close()``-returns-to-pool semantics.

    When the pool is exhausted, falls back to a plain short-lived connection
    (its ``close()`` really closes) rather than failing the caller.
    """
    from psycopg2.pool import PoolError

    pool = get_pool()
    try:
        return PooledConnection(pool, pool.getconn())
    except PoolError:
        import psycopg2

        logger.warning("PostgreSQL pool exhausted; using a one-off connection")
        return psycopg2.connect(
            database_dsn(),
            connect_timeout=int(os.environ.get("DB_CONNECT_TIMEOUT", "5")),
        )


def reset_pool_for_tests() -> None:
    global _POOL
    with _POOL_LOCK:
        pool, _POOL = _POOL, None
    if pool is not None:
        try:
            pool.closeall()
        except Exception:  # noqa: BLE001
            pass
