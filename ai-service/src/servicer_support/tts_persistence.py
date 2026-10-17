"""Best-effort TTS clip persistence on a bounded background executor.

Persisting a clip (WAV merge + MinIO upload + DB row) runs off the gRPC
stream thread so MinIO/DB latency never delays the client's onEnd / next
turn. One small fixed pool replaces a new thread per utterance; when the
backlog is full the clip is skipped (the live interview never depends on it).
"""

from __future__ import annotations

import logging
import os
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Callable

logger = logging.getLogger(__name__)

TTS_PERSIST_MAX_WORKERS = 4
# Pending + running clips; each holds one utterance of WAV bytes in memory.
TTS_PERSIST_MAX_PENDING = 32


class TTSPersistenceExecutor:
    """Bounded fire-and-forget executor for TTS clip persistence."""

    def __init__(
        self,
        persist: Callable[[Any, list[bytes]], None],
        *,
        max_workers: int = TTS_PERSIST_MAX_WORKERS,
        max_pending: int = TTS_PERSIST_MAX_PENDING,
    ) -> None:
        self._persist = persist
        self._executor = ThreadPoolExecutor(
            max_workers=max_workers, thread_name_prefix="tts-persist"
        )
        self._slots = threading.BoundedSemaphore(max(1, max_pending))
        self._closed = False

    def submit(self, request: Any, chunks: list[bytes]) -> Future | None:
        """Queue one clip; None when shutting down or the backlog is full."""
        if self._closed or not self._slots.acquire(blocking=False):
            logger.warning(
                "TTS persist skipped (backlog full or shutting down) session=%s",
                getattr(request, "session_id", ""),
            )
            return None
        try:
            future = self._executor.submit(self._persist, request, chunks)
        except RuntimeError as exc:  # executor already shut down
            self._slots.release()
            logger.warning("TTS persist not queued: %s", exc)
            return None
        future.add_done_callback(lambda _f: self._slots.release())
        return future

    def shutdown(self, wait: bool = True) -> None:
        """Stop accepting clips and drain the queued ones."""
        self._closed = True
        self._executor.shutdown(wait=wait)


def persist_tts_clip_best_effort(registry: Any, request: Any, chunks: list[bytes]) -> None:
    """Upload TTS WAV + DB row; log a warning on failure (never raise)."""
    try:
        from audit.rich_media.tts_clips import (
            default_db_connect,
            merge_wav_chunks,
            persist_tts_clip,
        )

        wav = merge_wav_chunks(chunks)
        if not wav:
            return
        minio_client = registry.minio_client
        if minio_client is None:
            logger.warning("TTS persist skipped: no minio_client")
            return
        bucket = registry.get_config(
            "minio_bucket",
            os.environ.get("MINIO_BUCKET", "interview-platform"),
        )
        persist_tts_clip(
            minio_client=minio_client,
            bucket=bucket,
            session_id=request.session_id,
            question_id=getattr(request, "question_id", "") or "",
            tts_start_ms=int(getattr(request, "tts_start_ms", 0) or 0),
            wav_bytes=wav,
            db_connect=default_db_connect,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "TTS persist failed session=%s: %s",
            getattr(request, "session_id", ""),
            exc,
        )
