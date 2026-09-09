#!/usr/bin/env python3
"""One-shot integrity reprocess for a session (dev/ops)."""
from __future__ import annotations

import logging
import os
import sys

logging.basicConfig(level=logging.INFO)

from minio import Minio

from audit.integrity.artifacts import wait_for_session_artifacts
from audit.integrity.worker import (
    VoiceprintAuditor,
    _db_connect,
    _ensure_integrity_schema,
    audit_session,
)


def main() -> int:
    sid = sys.argv[1] if len(sys.argv) > 1 else ""
    if not sid:
        print("usage: reprocess_integrity.py <session_id>", file=sys.stderr)
        return 2
    conn = _db_connect()
    _ensure_integrity_schema(conn)
    mc = Minio(
        os.environ["MINIO_ENDPOINT"],
        access_key=os.environ["MINIO_ACCESS_KEY"],
        secret_key=os.environ["MINIO_SECRET_KEY"],
        secure=False,
    )
    greeting = (
        f"s3://interview-platform/users/stream/audio/{sid}/greeting.wav"
    )
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT COUNT(*) FROM interview_qa
            WHERE session_id = %s
              AND answer_audio_path IS NOT NULL
              AND answer_audio_path <> ''
            """,
            (sid,),
        )
        n = int(cur.fetchone()[0] or 0)
    print("audio_paths", n)
    if n == 0:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE interview_qa
                SET answer_audio_path = %s
                WHERE session_id = %s
                  AND question_index = (
                    SELECT MIN(question_index) FROM interview_qa WHERE session_id = %s
                  )
                """,
                (greeting, sid, sid),
            )
        conn.commit()
        print("attached greeting as baseline path")

    arts = wait_for_session_artifacts(
        conn, sid, expected_audio=1, max_retries=1, initial_wait_sec=0.1
    )
    print("qa_rows", len(arts["qa"]), "signals", len(arts["signals"]))
    rep = audit_session(
        sid,
        minio_client=mc,
        bucket="interview-platform",
        auditor=VoiceprintAuditor(),
        conn=conn,
        artifacts=arts,
    )
    print(
        "tag",
        rep.get("integrity_tag"),
        "trust",
        rep.get("final_trust_score"),
        "voice",
        (rep.get("voice_biometrics") or {}).get("status"),
    )
    with conn.cursor() as cur:
        cur.execute(
            "SELECT integrity_tag, final_trust_score FROM integrity_reports WHERE session_id=%s",
            (sid,),
        )
        print("db", cur.fetchone())
    conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
