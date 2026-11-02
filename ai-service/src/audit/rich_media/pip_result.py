"""Result types and pure helpers for one rich-media rendering attempt."""

from __future__ import annotations

import os
from dataclasses import dataclass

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
