"""Per-stream STT confidence bookkeeping (contract P5 → interview_qa.feedback.stt).

whisper.cpp exposes a token probability per segment (mapped to
``avg_logprob``) but no compression ratio; the ratio is computed here from
the text the same way Whisper does (raw bytes / zlib bytes).
"""

from __future__ import annotations

import math
import zlib
from dataclasses import dataclass, field
from typing import Any

# Bounded payload: one answer rarely has more than a few dozen segments.
MAX_RECORDED_SEGMENTS = 60


def text_compression_ratio(text: str) -> float | None:
    """Whisper-style compression ratio of ``text`` (None for empty text)."""
    raw = (text or "").encode("utf-8")
    if not raw:
        return None
    return len(raw) / max(1, len(zlib.compress(raw)))


def is_low_confidence(
    avg_logprob: float | None,
    compression_ratio: float | None,
    *,
    low_confidence_logprob: float,
    compression_ratio_threshold: float,
) -> bool:
    if isinstance(avg_logprob, (int, float)) and avg_logprob < low_confidence_logprob:
        return True
    return (
        isinstance(compression_ratio, (int, float))
        and compression_ratio > compression_ratio_threshold
    )


@dataclass
class SttConfidenceTracker:
    """Accumulates accepted final segments over one StreamAudio stream."""

    segments: list[dict[str, Any]] = field(default_factory=list)
    hallucination_dropped: int = 0
    partials_held: int = 0
    _logprob_weighted: float = 0.0
    _weight: float = 0.0
    _any_low: bool = False

    def note_hallucination_dropped(self) -> None:
        self.hallucination_dropped += 1

    def note_partial_held(self) -> None:
        self.partials_held += 1

    def record(
        self,
        *,
        text: str,
        start_ms: int,
        end_ms: int,
        avg_logprob: float | None,
        low_confidence: bool,
    ) -> None:
        logprob = (
            float(avg_logprob)
            if isinstance(avg_logprob, (int, float)) and math.isfinite(avg_logprob)
            else None
        )
        if logprob is not None:
            # Weight by text length so a long confident sentence is not
            # outvoted by a one-word guess.
            weight = float(max(1, len(text)))
            self._logprob_weighted += logprob * weight
            self._weight += weight
        self._any_low = self._any_low or low_confidence
        if len(self.segments) < MAX_RECORDED_SEGMENTS:
            self.segments.append(
                {
                    "startMs": int(max(0, start_ms)),
                    "endMs": int(max(start_ms, end_ms)),
                    "text": text,
                    "avgLogprob": round(logprob, 4) if logprob is not None else None,
                    "lowConfidence": bool(low_confidence),
                }
            )

    def summary(self) -> dict[str, Any]:
        """P5 shape; empty dict when the stream produced nothing to report."""
        if not self.segments and not self.hallucination_dropped:
            return {}
        avg = self._logprob_weighted / self._weight if self._weight else None
        out: dict[str, Any] = {
            "avgLogprob": round(avg, 4) if avg is not None else None,
            "lowConfidence": bool(self._any_low),
            "hallucinationDropped": int(self.hallucination_dropped),
            "segments": list(self.segments),
            "source": "live",
        }
        if self.partials_held:
            out["partialsHeld"] = int(self.partials_held)
        return out


class SttConfidenceMixin:
    """Engine hooks; state lives in a fresh tracker per stream (never shared)."""

    _confidence: SttConfidenceTracker
    _stream_pcm_bytes: int

    def _reset_confidence(self) -> None:
        # Assign (never clear): stream engines are shallow copies of the parent.
        self._confidence = SttConfidenceTracker()
        self._stream_pcm_bytes = 0

    def _note_partial_held(self) -> None:
        self._confidence_tracker().note_partial_held()

    def _confidence_tracker(self) -> SttConfidenceTracker:
        tracker = getattr(self, "_confidence", None)
        if tracker is None:
            self._reset_confidence()
            tracker = self._confidence
        return tracker

    def _note_stream_pcm(self, nbytes: int) -> None:
        self._stream_pcm_bytes = int(getattr(self, "_stream_pcm_bytes", 0)) + int(nbytes)

    def _append_stream_pcm(self, pcm: bytes) -> None:
        """Append decoded PCM to the live buffer and count it for segment times."""
        if pcm:
            self._audio_buffer.extend(pcm)  # type: ignore[attr-defined]
            self._note_stream_pcm(len(pcm))

    def _window_offset_ms(self) -> int:
        """Answer-relative start of the current buffer (approximate)."""
        buffered = len(getattr(self, "_audio_buffer", b""))
        bps = getattr(self._config, "bytes_per_second", 32000) or 32000  # type: ignore[attr-defined]
        start = max(0, int(getattr(self, "_stream_pcm_bytes", 0)) - buffered)
        return int(start * 1000 / bps)

    def stt_confidence_summary(self) -> dict[str, Any]:
        return self._confidence_tracker().summary()
