"""Best-effort offline re-transcription of an assembled answer (report write-back)."""

from __future__ import annotations

import logging
import os
from pathlib import Path

from .models import AudioAssemblyState

logger = logging.getLogger(__name__)


def offline_stt_enabled() -> bool:
    return os.environ.get("ASSEMBLE_OFFLINE_STT", "true").strip().lower() in (
        "1",
        "true",
        "yes",
    )


def remove_file_quietly(file_path: str) -> None:
    """Remove a temp file, ignoring errors if it is already gone."""
    try:
        os.unlink(file_path)
    except OSError:
        pass  # File may already be removed or inaccessible


def offline_transcribe_best_effort(
    state: AudioAssemblyState,
    source_path: str | None = None,
) -> str | None:
    """Re-transcribe assembled WAV for report write-back (best-effort).

    ``source_path`` is the decoded answer WAV; we first run it through
    the clip guard, which measures clipping, softly reconstructs clipped runs,
    normalizes headroom, and writes a proper RIFF WAV that the offline ffmpeg
    path can read. Disabled when ``ASSEMBLE_OFFLINE_STT=0``. Never raises —
    live assembly must not fail because offline STT is unavailable.
    """
    if not offline_stt_enabled():
        return None
    path = source_path or state.temp_file_path
    if not path or not os.path.exists(path):
        return None

    prepared_path = f"{path}.stt.wav"
    transcribe_path = path
    try:
        from audio.clip_guard import prepare_for_offline

        stats = prepare_for_offline(Path(path), Path(prepared_path))
        state.clip_ratio = round(stats.clip_fraction, 4)
        # Only true hard-clipping marks the answer low-confidence. A merely
        # hot/loud mic that still transcribes fine is logged for diagnostics
        # but must not degrade the report or nag the candidate.
        state.clipped = stats.clipped
        transcribe_path = prepared_path
        if stats.clipped:
            logger.warning(
                "Clipping detected session=%s question=%s clip_ratio=%.3f "
                "peak_dbfs=%.1f rms_dbfs=%.1f — audio was hot; STT low-confidence",
                state.session_id,
                state.question_id,
                stats.clip_fraction,
                stats.peak_dbfs,
                stats.rms_dbfs,
            )
        elif stats.hot:
            logger.info(
                "Hot mic (diagnostic) session=%s question=%s rms_dbfs=%.1f "
                "peak_dbfs=%.1f — loud input, not flagged low-confidence",
                state.session_id,
                state.question_id,
                stats.rms_dbfs,
                stats.peak_dbfs,
            )
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Clip guard skipped session=%s question=%s: %s",
            state.session_id,
            state.question_id,
            exc,
        )
        transcribe_path = path

    try:
        from audit.rich_media.offline_answer_stt import transcribe_answer_offline

        text = transcribe_answer_offline(
            Path(transcribe_path),
            language=state.language,
            hotwords=list(getattr(state, "hotwords", None) or []),
        )
        text = (text or "").strip()
        if text:
            logger.info(
                "Offline assemble transcript session=%s question=%s chars=%d",
                state.session_id,
                state.question_id,
                len(text),
            )
        return text or None
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Offline assemble STT skipped session=%s question=%s: %s",
            state.session_id,
            state.question_id,
            exc,
        )
        return None
    finally:
        remove_file_quietly(prepared_path)
