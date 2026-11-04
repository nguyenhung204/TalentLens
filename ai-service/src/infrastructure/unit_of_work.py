"""Unit of work: the caller draws the transaction boundary, repositories do not.

``with unit_of_work(conn): repo.write(conn, ...)`` commits once when the block
exits normally and rolls back once (then re-raises) when it raises. Several
repository calls inside one block form one transaction, mirroring the
api-gateway ``TransactionManager.execute``. Repositories never call
``commit()`` / ``rollback()`` themselves (guarded by
``tests/test_architecture.py`` rule ``commit-outside-uow``).

Best-effort callers (heartbeat, TTS clip, second-voice evidence) keep their
``try/except`` *around* the ``with`` block, exactly as before.
"""

from __future__ import annotations

import contextlib
import logging
from typing import Any, Iterator

logger = logging.getLogger(__name__)


@contextlib.contextmanager
def unit_of_work(conn: Any) -> Iterator[Any]:
    """Commit ``conn`` on normal exit; roll back and re-raise on any exception
    (including a failing ``commit()``).

    A failing ``rollback()`` is swallowed (debug log) so the original error is
    the one the caller sees; the pooled connection is discarded by
    ``pooled_connection`` / ``PooledConnection.close`` in that case.
    """
    try:
        yield conn
        conn.commit()
    except BaseException as exc:
        try:
            conn.rollback()
        except Exception as rollback_exc:  # noqa: BLE001
            logger.debug("unit_of_work rollback failed after %r: %s", exc, rollback_exc)
        raise
