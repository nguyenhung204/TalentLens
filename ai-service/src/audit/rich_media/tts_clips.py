"""Persist live TTS clips consumed by offline PiP reconstruction.

Live streaming must never fail because MinIO/DB persistence failed.
"""

from __future__ import annotations

import io
import logging
import re
import uuid
import wave
from typing import Any

logger = logging.getLogger(__name__)

_SAFE_KEY = re.compile(r"[^a-zA-Z0-9._-]+")
_HR_Q_INDEX = re.compile(r"hr-q-(\d+)$", re.IGNORECASE)
_SOFT_TURN = re.compile(
    r"-(encourage|clarify|redirect|followup|confirm)-\d+$", re.IGNORECASE
)


def question_index_from_id(question_id: str) -> int:
    """Parse 1-based bank index from hr-q-N (soft-turn suffixes stripped)."""
    raw = (question_id or "").strip()
    if not raw:
        return 0
    stripped = _SOFT_TURN.sub("", raw)
    match = _HR_Q_INDEX.search(stripped)
    if match:
        try:
            return max(0, int(match.group(1)))
        except ValueError:
            return 0
    if stripped.isdigit():
        return int(stripped)
    return 0


def _safe_key_part(value: str, *, fallback: str = "unknown", max_len: int = 80) -> str:
    cleaned = _SAFE_KEY.sub("_", (value or "").strip()) or fallback
    return cleaned[:max_len]


def tts_clip_key_pattern(question_id: str) -> str:
    """POSIX regex matching exactly ``.../tts/{qid}-{seq}.wav`` for one id.

    ``seq`` never contains ``-``, so ``hr-q-2`` does not match the soft-turn
    clip ``hr-q-2-encourage-1-<seq>.wav`` (a ``LIKE '%/tts/hr-q-2-%'`` did, and
    ``_`` in a sanitised id was a LIKE wildcard). Mirrors the gateway's
    ``ttsClipKeyPattern``.
    """
    qid = _safe_key_part(question_id, fallback="unknown")
    # Sanitised ids hold only [A-Za-z0-9._-]; '.' is the one regex metachar.
    escaped = qid.replace(".", r"\.")
    return rf"/tts/{escaped}-[^/-]+\.wav$"


def wav_duration_ms(wav_bytes: bytes) -> int:
    """Return PCM duration in ms; 0 on parse failure."""
    if not wav_bytes:
        return 0
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate() or 1
            return max(0, int(frames * 1000 / rate))
    except wave.Error:
        return 0


def merge_wav_chunks(chunks: list[bytes]) -> bytes | None:
    """Concatenate PCM frames from one or more WAV blobs into a single WAV."""
    if not chunks:
        return None
    params: tuple[int, int, int, int, str, str] | None = None
    frames = bytearray()
    for raw in chunks:
        if not raw:
            continue
        try:
            with wave.open(io.BytesIO(raw), "rb") as wf:
                p = wf.getparams()
                if params is None:
                    params = p
                elif (
                    p.nchannels != params.nchannels
                    or p.sampwidth != params.sampwidth
                    or p.framerate != params.framerate
                ):
                    logger.warning("TTS WAV param mismatch; skipping chunk")
                    continue
                frames.extend(wf.readframes(wf.getnframes()))
        except wave.Error:
            logger.warning("TTS WAV chunk unreadable; skipping")
            continue
    if params is None or not frames:
        return None
    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setnchannels(params.nchannels)
        wf.setsampwidth(params.sampwidth)
        wf.setframerate(params.framerate)
        wf.writeframes(bytes(frames))
    return out.getvalue()


def persist_tts_clip(
    *,
    minio_client: Any,
    bucket: str,
    session_id: str,
    question_id: str,
    tts_start_ms: int,
    wav_bytes: bytes,
    db_connect: Any | None = None,
    seq: int | str | None = None,
) -> str | None:
    """Upload WAV + insert interview_media(media_type='tts'). Returns s3 path or None.

    ``seq`` defaults to a unique suffix so replay never overwrites prior objects.
    A prior row of the *same* question key whose window overlaps this clip is
    the same playback persisted again (retry / barge-in re-request) and is
    replaced so PiP does not double-amix. A non-overlapping one is a genuine
    repeat-question replay and is kept.
    """
    if not wav_bytes or not session_id:
        return None
    sid = _safe_key_part(session_id, fallback="session")
    qid = _safe_key_part(question_id, fallback="unknown")
    # No '-' in seq: the exact key pattern relies on it.
    seq_part = (
        _safe_key_part(str(seq), fallback="0").replace("-", "_")
        if seq is not None
        else uuid.uuid4().hex[:12]
    )
    object_key = f"sessions/{sid}/tts/{qid}-{seq_part}.wav"
    try:
        minio_client.put_object(
            bucket_name=bucket,
            object_name=object_key,
            data=io.BytesIO(wav_bytes),
            length=len(wav_bytes),
            content_type="audio/wav",
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "TTS MinIO upload failed session=%s q=%s: %s",
            sid,
            qid,
            exc,
        )
        return None

    minio_path = f"s3://{bucket}/{object_key}"
    if db_connect is None:
        return minio_path

    start_ms = max(0, int(tts_start_ms))
    duration_ms = wav_duration_ms(wav_bytes)
    end_ms = start_ms + duration_ms
    try:
        conn = db_connect()
        try:
            with conn.cursor() as cur:
                # Same playback persisted twice → keep only the newest copy.
                cur.execute(
                    """
                    DELETE FROM interview_media
                    WHERE session_id = %s
                      AND media_type = 'tts'
                      AND minio_path ~ %s
                      AND start_ms < %s
                      AND GREATEST(end_ms, start_ms + 1) > %s
                    """,
                    (
                        session_id,
                        tts_clip_key_pattern(question_id),
                        max(end_ms, start_ms + 1),
                        start_ms,
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO interview_media
                      (session_id, question_index, media_type, minio_path, start_ms, end_ms)
                    VALUES (%s, %s, 'tts', %s, %s, %s)
                    """,
                    (
                        session_id,
                        question_index_from_id(question_id),
                        minio_path,
                        start_ms,
                        end_ms,
                    ),
                )
            conn.commit()
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "TTS interview_media insert failed session=%s: %s",
            session_id,
            exc,
        )
        # Object is still useful if rich-media can find it via prefix later.
    return minio_path


def default_db_connect():
    """Same env as rich-media / integrity workers.

    In the ai-service process this borrows from the shared connection pool
    (``close()`` returns it) instead of opening a new connection per TTS clip;
    the slim worker images without ``infrastructure.db_pool`` connect directly.
    """
    try:
        from infrastructure.db_pool import connect_pooled
    except ImportError:
        connect_pooled = None  # type: ignore[assignment]
    if connect_pooled is not None:
        try:
            return connect_pooled()
        except Exception as exc:  # noqa: BLE001
            logger.debug("Pooled DB connect unavailable (%s); connecting directly", exc)

    from infrastructure.connection_config import db_connect

    return db_connect()
