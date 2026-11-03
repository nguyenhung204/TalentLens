"""SQL for ``worker_heartbeats`` (migration 46); never commits.

Lives under ``messaging/`` because the slim integrity-worker image ships that
package whole (see ``Dockerfile.workers``) and the heartbeat is worker plumbing.
"""

from __future__ import annotations

from typing import Any

UPSERT_SQL = """
    INSERT INTO worker_heartbeats (worker_name, host, last_seen_at, meta)
    VALUES (%s, %s, NOW(), %s::jsonb)
    ON CONFLICT (worker_name) DO UPDATE
       SET host = EXCLUDED.host,
           last_seen_at = EXCLUDED.last_seen_at,
           meta = EXCLUDED.meta
"""


def upsert_heartbeat(conn: Any, worker_name: str, host: str, meta_json: str) -> None:
    with conn.cursor() as cur:
        cur.execute(UPSERT_SQL, (worker_name, host, meta_json))
