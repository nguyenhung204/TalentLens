#!/usr/bin/env python3
"""One-shot rich-media reprocess (PiP stitch + chapters) for a session."""
from __future__ import annotations

import logging
import os
import sys

from audit.object_storage import minio_client_from_env
from audit.rich_media.worker import (
    _db_connect,
    _ensure_schema,
    process_session,
)


def main() -> int:
    logging.basicConfig(level=logging.INFO)
    sid = sys.argv[1] if len(sys.argv) > 1 else ""
    if not sid:
        print("usage: reprocess_rich_media.py <session_id>", file=sys.stderr)
        return 2

    conn = None
    try:
        conn = _db_connect()
        _ensure_schema(conn)
        mc = minio_client_from_env()
        bucket = os.environ.get("MINIO_BUCKET", "interview-platform")
        process_session(
            conn,
            mc,
            bucket,
            sid,
            wait_for_media=False,
        )
        with conn.cursor() as cur:
            cur.execute(
                "SELECT status, duration_ms, minio_path, error_message "
                "FROM interview_pip_media WHERE session_id=%s",
                (sid,),
            )
            print("pip", cur.fetchone())
            cur.execute(
                "SELECT COUNT(*) FROM interview_sentence_chapters WHERE session_id=%s",
                (sid,),
            )
            print("chapters", cur.fetchone())
            cur.execute(
                "SELECT COUNT(*) FROM interview_media "
                "WHERE session_id=%s AND media_type='tts'",
                (sid,),
            )
            print("tts_rows", cur.fetchone())
    finally:
        if conn is not None:
            conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
