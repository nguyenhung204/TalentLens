"""Benchmark offline answer transcription for one stored interview session."""

from __future__ import annotations

import argparse
import json
import tempfile
import time
from pathlib import Path

from audit.object_storage import download_minio_object, minio_client_from_env, parse_s3_path
from audit.rich_media.chapters import transcribe_answer_text_offline
from audit.rich_media.repository import _db_connect, _fetch_qa_audio


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("session_id")
    args = parser.parse_args()
    conn = _db_connect()
    rows = _fetch_qa_audio(conn, args.session_id)
    client = minio_client_from_env()
    results = []
    with tempfile.TemporaryDirectory(prefix="stt_bench_") as temp:
        for question_index, s3_path in rows:
            bucket, key = parse_s3_path(s3_path, "interview-platform")
            wav_path = Path(temp) / f"q{question_index}.wav"
            download_minio_object(client, bucket, key, wav_path)
            started = time.monotonic()
            transcript = transcribe_answer_text_offline(wav_path, language="vi")
            results.append(
                {
                    "question_index": question_index,
                    "seconds": round(time.monotonic() - started, 3),
                    "transcript": transcript,
                }
            )
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main()
