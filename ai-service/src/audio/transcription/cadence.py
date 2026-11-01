"""Zero-cost speech cadence analysis from Whisper segment/word timestamps.

Detects scripted reading (high WPM + low thinking-pause density) without
extra models. Metrics are summary-only — never forwarded on the realtime
gRPC transcription wire.
"""

from __future__ import annotations

import logging
import os
from typing import Any

logger = logging.getLogger("ai_service.cadence")

# Word-level timestamps (finer): tighter thresholds.
DEFAULT_WPM_SCRIPTED = 150.0
DEFAULT_PAUSE_GAP_SEC = 0.50
DEFAULT_PAUSE_RATE_SCRIPTED = 0.02

# Segment-level timestamps (coarser): avoid false positives on fast natural speech.
DEFAULT_SEGMENT_WPM_SCRIPTED = 165.0
DEFAULT_SEGMENT_PAUSE_RATE_SCRIPTED = 0.01

# WPM counts whitespace-separated words. Vietnamese writes one syllable per
# word (~1.4 syllables per English word), so the same natural speaking pace
# yields ~1.4x more "words" per minute and must not trip the English-tuned
# scripted-reading threshold.
VI_WPM_FACTOR = 1.4


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def analyze_speech_cadence(
    segments_or_words: list[dict[str, Any]],
    total_duration_sec: float,
    *,
    wpm_scripted_threshold: float | None = None,
    pause_gap_sec: float | None = None,
    pause_rate_scripted_threshold: float | None = None,
    language: str | None = None,
) -> dict[str, Any]:
    """Compute WPM / thinking-pause metrics for integrity auditing.

    Prefer word-level entries ``{word, start, end}``. Fallback: segment
    gaps plus word count from joined segment text.
    """
    empty: dict[str, Any] = {
        "wpm": 0.0,
        "thinking_pauses": 0,
        "pause_rate": 0.0,
        "is_scripted_flag": False,
        "cadence_score": 1.0,
    }
    if not segments_or_words or total_duration_sec <= 0:
        return empty

    first = segments_or_words[0]
    word_level = "word" in first
    has_timing = "start" in first and "end" in first

    if word_level:
        default_wpm = DEFAULT_WPM_SCRIPTED
        default_pause_rate = DEFAULT_PAUSE_RATE_SCRIPTED
    else:
        # Medium #8: looser WPM + stricter pause-rate for segment-only timings.
        default_wpm = DEFAULT_SEGMENT_WPM_SCRIPTED
        default_pause_rate = DEFAULT_SEGMENT_PAUSE_RATE_SCRIPTED

    wpm_thresh = (
        float(wpm_scripted_threshold)
        if wpm_scripted_threshold is not None
        else _env_float(
            "CADENCE_WPM_SCRIPTED" if word_level else "CADENCE_SEGMENT_WPM_SCRIPTED",
            default_wpm,
        )
    )
    if wpm_scripted_threshold is None and (language or "").lower().startswith("vi"):
        wpm_thresh *= _env_float("CADENCE_VI_WPM_FACTOR", VI_WPM_FACTOR)
    gap_thresh = (
        float(pause_gap_sec)
        if pause_gap_sec is not None
        else _env_float("CADENCE_PAUSE_GAP_SEC", DEFAULT_PAUSE_GAP_SEC)
    )
    pause_rate_thresh = (
        float(pause_rate_scripted_threshold)
        if pause_rate_scripted_threshold is not None
        else _env_float(
            "CADENCE_PAUSE_RATE_SCRIPTED"
            if word_level
            else "CADENCE_SEGMENT_PAUSE_RATE_SCRIPTED",
            default_pause_rate,
        )
    )

    thinking_pauses = 0
    if has_timing:
        for i in range(len(segments_or_words) - 1):
            try:
                gap = float(segments_or_words[i + 1]["start"]) - float(
                    segments_or_words[i]["end"]
                )
            except (KeyError, TypeError, ValueError):
                continue
            if gap > gap_thresh:
                thinking_pauses += 1

    if word_level:
        total_words = len(segments_or_words)
    else:
        text_full = " ".join(
            str(seg.get("text") or seg.get("word") or "").strip()
            for seg in segments_or_words
        )
        total_words = len(text_full.split())

    if total_words <= 0:
        return empty

    wpm = (total_words / total_duration_sec) * 60.0
    pause_rate = thinking_pauses / max(total_words, 1)
    is_scripted = (wpm > wpm_thresh) and (pause_rate < pause_rate_thresh)
    cadence_score = 0.3 if is_scripted else 1.0

    metrics: dict[str, Any] = {
        "wpm": round(wpm, 1),
        "thinking_pauses": thinking_pauses,
        "pause_rate": round(pause_rate, 3),
        "is_scripted_flag": is_scripted,
        "cadence_score": cadence_score,
    }
    if not word_level:
        metrics["confidence"] = "ESTIMATED_FROM_SEGMENTS"

    if is_scripted:
        logger.warning(
            "[Cadence Engine] Scripted reading detected! WPM=%.1f, PauseRate=%.3f "
            "(word_level=%s)",
            wpm,
            pause_rate,
            word_level,
        )

    return metrics
