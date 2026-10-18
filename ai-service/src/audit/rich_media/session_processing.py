"""Rebuild one session's rich media: PiP stitch + transcript chapters.

Pure rendering against PostgreSQL + MinIO; no Kafka. Driven by the job
runner in :mod:`audit.rich_media.worker` and by
``scripts/reprocess_rich_media.py``.
"""

from __future__ import annotations

import logging
import os
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from minio import Minio

from .stitching import TtsClip, probe_duration_ms, stitch_pip_from_chunks
from audit.object_storage import download_minio_object, parse_s3_path
from .chapters import (
    build_chapters_for_qa,
    compute_question_timeline_offsets,
    ensure_pcm_wav_16k,
    wav_duration_ms,
)
from .offline_answer_stt import transcribe_answer_offline
from .offline_transcription import (
    mark_offline_attempted,
    maybe_emit_offline_ready,
    write_back_answer_text,
)
from .timeline import (
    answer_starts_on_recording_clock,
    question_starts_from_chunk_durations,
    remap_chapters_to_questions,
)

from .repository import (
    _fetch_answer_start_by_question,
    _fetch_question_tts_end_by_question,
    _fetch_tts_clips,
    _fetch_qa_audio,
    _fetch_media_chunks,
    _fetch_media_start_by_question,
    _persist_probed_chunk_timeline,
    _session_language,
    _session_stt_hotwords,
    _replace_chapters,
    _upsert_pip,
)

logger = logging.getLogger("rich_media_worker")

LATCH_MAX_RETRIES = int(os.environ.get("RICH_MEDIA_LATCH_MAX_RETRIES", "8"))
LATCH_INITIAL_WAIT_SEC = float(os.environ.get("RICH_MEDIA_LATCH_SEC", "8"))
# A completed MP4 which is much shorter than its source chunks is corrupt even
# when FFmpeg exits successfully (a common failure mode with MediaRecorder
# WebM timeslices). Never expose it as a playable recording.
MIN_PIP_DURATION_RATIO = float(os.environ.get("RICH_MEDIA_MIN_PIP_DURATION_RATIO", "0.80"))


@dataclass(frozen=True)
class RichMediaResult:
    """Durable outcome used by the retry queue after one rendering attempt."""

    pip_status: str
    duration_ms: int
    chapter_count: int
    error_message: str | None = None

    @property
    def complete(self) -> bool:
        return self.pip_status == "ready" and self.chapter_count > 0


class MediaPendingError(Exception):
    """Retryable: camera/screen chunks not finalized yet — do not Kafka-commit."""


def _pip_duration_is_acceptable(
    rendered_duration_ms: int,
    expected_duration_ms: int,
    *,
    minimum_ratio: float = MIN_PIP_DURATION_RATIO,
) -> bool:
    """Return whether an FFmpeg output covers a safe proportion of its source.

    The final MediaRecorder timeslice and camera/screen tracks can differ a
    little, so this is deliberately tolerant. A 30-second MP4 from several
    minutes of uploaded chunks, however, is always a failed stitch.
    """
    expected = max(0, int(expected_duration_ms))
    rendered = max(0, int(rendered_duration_ms))
    if expected <= 0:
        return rendered > 0
    ratio = min(1.0, max(0.0, float(minimum_ratio)))
    return rendered >= max(1_000, int(expected * ratio))


def _summarize_warnings(warnings: list[str], *, limit: int = 1500) -> str | None:
    """Compact, bounded warning text for ``interview_pip_media.error_message``."""
    if not warnings:
        return None
    text = f"{len(warnings)} warning(s): " + "; ".join(warnings)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _answer_timeline_starts(
    conn,
    session_id: str,
    question_indices: list[int],
    chunk_start_by_q: dict[int, int],
) -> dict[int, int]:
    """Answer-WAV starts on the recording clock (real, else TTS-end estimate)."""
    answer_start_by_q = _fetch_answer_start_by_question(conn, session_id)
    try:
        question_tts_end_by_q = _fetch_question_tts_end_by_question(conn, session_id)
    except Exception as exc:  # noqa: BLE001 — estimate only
        logger.warning("Question TTS lookup failed session=%s: %s", session_id, exc)
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        question_tts_end_by_q = {}
    return answer_starts_on_recording_clock(
        question_indices,
        answer_start_by_q=answer_start_by_q,
        chunk_start_by_q=chunk_start_by_q,
        question_tts_end_by_q=question_tts_end_by_q,
    )


def _media_chunk_count(media: dict[str, list[tuple[int, str, int]]]) -> int:
    return len(media.get("video") or []) + len(media.get("screen") or [])


def _wait_for_media_chunks(conn, session_id: str) -> dict[str, list[tuple[int, str, int]]]:
    """Poll interview_media with exponential backoff after session.completed."""
    wait = LATCH_INITIAL_WAIT_SEC
    media = _fetch_media_chunks(conn, session_id)
    if _media_chunk_count(media) > 0:
        return media

    for attempt in range(LATCH_MAX_RETRIES):
        logger.info(
            "Waiting for media chunks session=%s attempt=%s/%s sleep=%.1fs",
            session_id,
            attempt + 1,
            LATCH_MAX_RETRIES,
            wait,
        )
        time.sleep(wait)
        media = _fetch_media_chunks(conn, session_id)
        if _media_chunk_count(media) > 0:
            return media
        wait = min(wait * 1.5, 30.0)

    return media


def _load_session_hotwords(conn, session_id: str) -> list[str]:
    """Hotwords are an accuracy hint only: a lookup failure never blocks media."""
    try:
        return _session_stt_hotwords(conn, session_id)
    except Exception as exc:  # noqa: BLE001
        logger.warning("STT hotwords lookup failed session=%s: %s", session_id, exc)
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        return []


def transcribe_answer_for_write_back(
    wav_path: Path,
    *,
    language: str | None,
    hotwords: list[str],
) -> str:
    """Backup offline transcript: same hotwords + Silero VAD as assemble-time
    re-STT, decoded with the offline model (degenerate output -> "")."""
    return transcribe_answer_offline(
        wav_path,
        language=language,
        hotwords=hotwords,
    )


def process_session(
    conn,
    minio_client: Minio,
    bucket: str,
    session_id: str,
    *,
    wait_for_media: bool = True,
) -> RichMediaResult:
    lang = _session_language(conn, session_id)
    hotwords = _load_session_hotwords(conn, session_id)
    qa_rows = _fetch_qa_audio(conn, session_id)
    media = (
        _wait_for_media_chunks(conn, session_id)
        if wait_for_media
        else _fetch_media_chunks(conn, session_id)
    )

    work = Path(tempfile.mkdtemp(prefix=f"richmedia_{session_id[:8]}_"))
    # Non-fatal losses (a chunk / clip that failed to download) are surfaced in
    # interview_pip_media.error_message instead of vanishing into logs.
    warnings: list[str] = []
    try:
        # --- Download camera/screen first so we can ffprobe real durations ---
        # Gateway finalize still writes chunk_index*10s placeholders; chapter
        # offsets must use probed length (last chunk is usually shorter).
        screen_local: list[Path] = []
        camera_local: list[Path] = []
        screen_meta: list[tuple[str, int, Path]] = []  # minio_path, qi, local
        camera_meta: list[tuple[str, int, Path]] = []

        for i, (_ms, path, qi) in enumerate(media.get("screen") or []):
            bkt, key = parse_s3_path(path, bucket)
            dest = work / f"screen_{i:04d}{Path(key).suffix or '.webm'}"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                screen_local.append(dest)
                screen_meta.append((path, qi, dest))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download screen chunk failed: %s", exc)
                warnings.append(f"screen chunk {Path(key).name} not downloaded: {exc}")
        for i, (_ms, path, qi) in enumerate(media.get("video") or []):
            bkt, key = parse_s3_path(path, bucket)
            dest = work / f"camera_{i:04d}{Path(key).suffix or '.webm'}"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                camera_local.append(dest)
                camera_meta.append((path, qi, dest))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download camera chunk failed: %s", exc)
                warnings.append(f"camera chunk {Path(key).name} not downloaded: {exc}")

        if not screen_local and not camera_local:
            if wait_for_media:
                _upsert_pip(
                    conn,
                    session_id,
                    minio_path=None,
                    duration_ms=0,
                    status="pending",
                    error_message="Waiting for camera/screen chunks (session.media_ready)",
                )
                raise MediaPendingError(
                    f"No camera/screen chunks in interview_media for session={session_id}"
                )
            _upsert_pip(
                conn,
                session_id,
                minio_path=None,
                duration_ms=0,
                status="failed",
                error_message="session.media_ready but no camera/screen chunks",
            )
            return RichMediaResult(
                pip_status="failed",
                duration_ms=0,
                chapter_count=0,
                error_message="No verified camera/screen media",
            )

        # Prefer camera timeline; fall back to screen when cam missing.
        timeline_meta = camera_meta or screen_meta
        timeline_type = "video" if camera_meta else "screen"
        probed_rows: list[tuple[int, int]] = []
        probed_persist: list[tuple[str, int, int]] = []
        for minio_path, qi, dest in timeline_meta:
            dur = probe_duration_ms(dest)
            if dur <= 0:
                dur = 10_000
                logger.warning(
                    "ffprobe returned 0 for %s; falling back to 10s placeholder",
                    dest.name,
                )
            probed_rows.append((qi, dur))
            probed_persist.append((minio_path, qi, dur))

        media_start_by_q = question_starts_from_chunk_durations(probed_rows)
        expected_pip_duration_ms = sum(duration for _qi, duration in probed_rows)
        if not media_start_by_q:
            media_start_by_q = _fetch_media_start_by_question(conn, session_id)
        else:
            try:
                _persist_probed_chunk_timeline(conn, session_id, timeline_type, probed_persist)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Failed to persist probed timeline session=%s: %s",
                    session_id,
                    exc,
                )
            logger.info(
                "Probed media timeline session=%s type=%s starts=%s",
                session_id,
                timeline_type,
                media_start_by_q,
            )

        # --- Word-level chapters (global PiP timeline offsets) ---
        all_chapters: list[dict[str, Any]] = []
        wav_duration_by_q: dict[int, int] = {}
        local_wavs: dict[int, Path] = {}

        for qi, s3_path in qa_rows:
            try:
                bkt, key = parse_s3_path(s3_path, bucket)
                dest = work / f"answer_q{qi}.wav"
                download_minio_object(minio_client, bkt, key, dest)
                try:
                    dest = ensure_pcm_wav_16k(dest, work / f"answer_q{qi}_pcm.wav")
                except Exception as conv_exc:  # noqa: BLE001
                    logger.warning(
                        "Answer audio normalize failed session=%s q=%s: %s",
                        session_id,
                        qi,
                        conv_exc,
                    )
                    warnings.append(f"answer audio q{qi} unreadable: {conv_exc}")
                    continue
                local_wavs[qi] = dest
                try:
                    wav_duration_by_q[qi] = wav_duration_ms(dest)
                except Exception:  # noqa: BLE001
                    wav_duration_by_q[qi] = 0
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Download answer audio failed session=%s q=%s: %s",
                    session_id,
                    qi,
                    exc,
                )
                warnings.append(f"answer audio q{qi} not downloaded: {exc}")

        # Anchor each answer WAV where it really starts, not at the first
        # chunk tagged with the question (which overlaps greeting/question TTS).
        answer_starts = _answer_timeline_starts(
            conn, session_id, list(local_wavs.keys()), media_start_by_q
        )
        offsets = compute_question_timeline_offsets(
            list(local_wavs.keys()),
            media_start_by_q=answer_starts,
            wav_duration_by_q=wav_duration_by_q,
        )

        for qi, dest in local_wavs.items():
            try:
                chapters = build_chapters_for_qa(
                    dest,
                    question_index=qi,
                    timeline_offset_ms=offsets.get(qi, 0),
                    language=lang,
                )
                all_chapters.extend(chapters)
                # Backup write-back for report/eval when assemble-time STT skipped.
                try:
                    offline_text = transcribe_answer_for_write_back(
                        dest, language=lang, hotwords=hotwords
                    )
                    if offline_text:
                        write_back_answer_text(
                            conn,
                            session_id=session_id,
                            question_index=qi,
                            offline_text=offline_text,
                        )
                    else:
                        mark_offline_attempted(
                            conn,
                            session_id=session_id,
                            question_index=qi,
                            source="offline_failed",
                        )
                except Exception as wb_exc:  # noqa: BLE001
                    logger.warning(
                        "Offline write-back failed session=%s q=%s: %s",
                        session_id,
                        qi,
                        wb_exc,
                    )
                    try:
                        mark_offline_attempted(
                            conn,
                            session_id=session_id,
                            question_index=qi,
                            source="offline_failed",
                        )
                    except Exception:  # noqa: BLE001
                        pass
            except Exception as exc:  # noqa: BLE001
                logger.warning("Chapter STT failed session=%s q=%s: %s", session_id, qi, exc)
                try:
                    mark_offline_attempted(
                        conn,
                        session_id=session_id,
                        question_index=qi,
                        source="offline_failed",
                    )
                except Exception:  # noqa: BLE001
                    pass
        try:
            maybe_emit_offline_ready(conn, session_id)
        except Exception as ready_exc:  # noqa: BLE001
            logger.warning("offline ready emit failed session=%s: %s", session_id, ready_exc)
        if all_chapters:
            _replace_chapters(conn, session_id, all_chapters)
            logger.info(
                "Wrote %d sentence chapters for session=%s offsets=%s",
                len(all_chapters),
                session_id,
                offsets,
            )

        # --- PiP stitch ---
        out_mp4 = work / "pip.mp4"
        tts_local: list[TtsClip] = []
        for i, (start_ms, path) in enumerate(_fetch_tts_clips(conn, session_id)):
            try:
                bkt, key = parse_s3_path(path, bucket)
                dest = work / f"tts_{i:04d}{Path(key).suffix or '.wav'}"
                download_minio_object(minio_client, bkt, key, dest)
                tts_local.append(TtsClip(path=dest, start_ms=start_ms))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download TTS clip failed: %s", exc)
                warnings.append(f"AI voice clip {Path(path).name} not downloaded: {exc}")

        stitch_errors: list[str] = []
        ok = stitch_pip_from_chunks(
            screen_chunks=screen_local,
            camera_chunks=camera_local,
            output_path=out_mp4,
            work_dir=work,
            tts_clips=tts_local,
            errors=stitch_errors,
        )
        if not ok:
            message = "ffmpeg PiP stitch failed"
            if stitch_errors:
                message = f"{message}: {stitch_errors[-1]}"[:2000]
            _upsert_pip(
                conn,
                session_id,
                minio_path=None,
                duration_ms=0,
                status="failed",
                error_message=message,
            )
            return RichMediaResult(
                pip_status="failed",
                duration_ms=0,
                chapter_count=len(all_chapters),
                error_message=message,
            )

        duration_ms = probe_duration_ms(out_mp4)
        if not _pip_duration_is_acceptable(duration_ms, expected_pip_duration_ms):
            message = (
                "PiP output is too short: "
                f"rendered={duration_ms}ms expected~{expected_pip_duration_ms}ms "
                f"minimum_ratio={MIN_PIP_DURATION_RATIO:.2f}"
            )
            logger.error("%s session=%s", message, session_id)
            _upsert_pip(
                conn,
                session_id,
                minio_path=None,
                duration_ms=duration_ms,
                status="failed",
                error_message=message,
            )
            return RichMediaResult(
                pip_status="failed",
                duration_ms=duration_ms,
                chapter_count=len(all_chapters),
                error_message=message,
            )
        object_key = f"sessions/{session_id}/pip/interview-pip.mp4"
        minio_client.fput_object(
            bucket,
            object_key,
            str(out_mp4),
            content_type="video/mp4",
        )
        minio_path = f"s3://{bucket}/{object_key}"
        _upsert_pip(
            conn,
            session_id,
            minio_path=minio_path,
            duration_ms=duration_ms,
            status="ready",
            error_message=_summarize_warnings(warnings),
        )
        logger.info("PiP ready session=%s path=%s", session_id, minio_path)

        # Netflix seek needs chapters even when answer WAVs were missing /
        # mis-attached (e.g. greeting stole Q1 path). Fall back to PiP audio.
        if not all_chapters and out_mp4.is_file():
            try:
                pip_wav = ensure_pcm_wav_16k(out_mp4, work / "pip_audio.wav")
                fallback_qi = min(media_start_by_q.keys()) if media_start_by_q else 0
                raw_chapters = build_chapters_for_qa(
                    pip_wav,
                    question_index=fallback_qi,
                    timeline_offset_ms=0,
                    language=lang,
                )
                all_chapters = remap_chapters_to_questions(raw_chapters, media_start_by_q)
                if all_chapters:
                    _replace_chapters(conn, session_id, all_chapters)
                    logger.info(
                        "Wrote %d PiP-audio fallback chapters session=%s qi_map=%s",
                        len(all_chapters),
                        session_id,
                        media_start_by_q,
                    )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "PiP audio chapter fallback failed session=%s: %s",
                    session_id,
                    exc,
                )
        if not all_chapters:
            return RichMediaResult(
                pip_status="ready",
                duration_ms=duration_ms,
                chapter_count=0,
                error_message="PiP rendered but no usable transcript chapters were produced",
            )
        return RichMediaResult(
            pip_status="ready",
            duration_ms=duration_ms,
            chapter_count=len(all_chapters),
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
