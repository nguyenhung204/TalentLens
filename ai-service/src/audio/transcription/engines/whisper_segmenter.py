"""Utterance segmentation for the streaming Whisper engine.

Decides when buffered PCM becomes a partial (cadence + global partial budget)
or a final (trailing silence / max utterance), and merges committed text.
"""

from __future__ import annotations

import logging
import time
from typing import TYPE_CHECKING, Any

from ..cadence import analyze_speech_cadence
from ..hypothesis import _token_set, prefer_stable_partial, token_jaccard
from ..types import TranscriptionSegment
from .partial_budget import get_partial_budget, partial_window_cap_seconds

if TYPE_CHECKING:
    from ..config import StreamConfig
    from ..energy import SpeechEnergyAnalyzer

# Same logger name as before the split so log routing/filters are unchanged.
logger = logging.getLogger(f"{__package__}.whisper")

# First partial of an utterance needs this much speech after silence trim
# ("Tentu" / "Hmm." appeared at 1.0 s of audio).
PARTIAL_MIN_SPEECH_SECONDS = 1.2
# Stability gate: a partial that shares almost nothing with the last emitted
# one (and does not contain half of it) is held until a later partial agrees.
PARTIAL_UNSTABLE_JACCARD = 0.2
PARTIAL_CONTAINS_FRACTION = 0.5
PARTIAL_CONFIRM_JACCARD = 0.5
PARTIAL_GATE_MIN_TOKENS = 3


class UtteranceSegmenterMixin:
    """Partial/final cadence over ``self._audio_buffer`` (engine state owner)."""

    # Owned and initialised by WhisperTranscriptionEngine.
    _config: StreamConfig
    _energy: SpeechEnergyAnalyzer
    _device: str
    _audio_buffer: bytearray
    _bytes_since_transcribe: int
    _last_transcribe_time: float
    _current_hypothesis: str
    _transcript_parts: list[str]
    _language_hint: str | None
    _locked_language: str | None
    _stream_key: int
    _last_timing_segments: list[dict[str, Any]]
    _last_audio_duration_sec: float
    last_cadence_metrics: dict[str, Any] | None
    # Partial stability state (reset in _reset_partial_state).
    _held_partial: str
    _emitted_partial: str
    _partial_emitted: bool
    _partial_covers_utterance: bool

    if TYPE_CHECKING:  # provided by WhisperDecodeMixin; never shadow it at runtime

        def _run_whisper(
            self, pcm_data: bytes, *, is_final: bool = False
        ) -> str | None: ...

    def _reset_partial_state(self) -> None:
        """Forget everything partial-related (end of utterance / stream reset)."""
        self._current_hypothesis = ""
        self._held_partial = ""
        self._emitted_partial = ""
        self._partial_emitted = False
        self._partial_covers_utterance = False

    def _partial_window(self, pcm: bytes) -> bytes:
        """Audio a partial decodes: the whole utterance, capped (INV1 support).

        Bounded by ``stt.partial_window_seconds``, ``stt.max_utterance_seconds``
        and the encoder context of ``STT_PARTIAL_AUDIO_CTX`` (never cut audio the
        encoder cannot see).
        """
        cfg = self._config
        window_s = min(
            cfg.partial_window_seconds,
            cfg.max_utterance_seconds,
            partial_window_cap_seconds(),
        )
        window_bytes = int(window_s * cfg.bytes_per_second)
        window_bytes -= window_bytes % max(1, cfg.bytes_per_sample)
        if window_bytes > 0 and len(pcm) > window_bytes:
            return pcm[-window_bytes:]
        return pcm

    def _first_partial_too_short(self, window_pcm: bytes) -> bool:
        """True while the utterance has < PARTIAL_MIN_SPEECH_SECONDS of speech."""
        if self._partial_emitted:
            return False
        trimmed = self._energy.trim_silence(window_pcm)
        return len(trimmed) < int(PARTIAL_MIN_SPEECH_SECONDS * self._config.bytes_per_second)

    def _partial_is_unstable(self, hypothesis: str) -> bool:
        """Ghost-like rewrite: ~no overlap with the last emitted partial."""
        emitted = self._emitted_partial
        if not emitted or len(hypothesis.split()) < PARTIAL_GATE_MIN_TOKENS:
            return False
        if token_jaccard(hypothesis, emitted) >= PARTIAL_UNSTABLE_JACCARD:
            return False
        prev = _token_set(emitted)
        if prev and len(prev & _token_set(hypothesis)) / len(prev) >= PARTIAL_CONTAINS_FRACTION:
            return False
        return True

    def _partial_interval_seconds(self) -> float:
        if self._device == "cpu":
            return self._config.cpu_partial_interval_seconds
        return self._config.partial_interval_seconds

    def _maybe_transcribe(self) -> list[TranscriptionSegment]:
        cfg = self._config
        bytes_per_second = cfg.bytes_per_second
        pending_seconds = len(self._audio_buffer) / bytes_per_second
        if pending_seconds < cfg.min_transcribe_seconds:
            return []

        tail_bytes = int(cfg.trailing_silence_seconds * bytes_per_second)
        trailing_silent = (
            len(self._audio_buffer) >= tail_bytes
            and self._energy.rms(bytes(self._audio_buffer[-tail_bytes:]))
            < cfg.silence_rms
        )

        if pending_seconds >= cfg.max_utterance_seconds:
            # Force a final commit instead of silently trimming forever —
            # otherwise continuous noise/speech never yields transcript:final.
            forced_end = True
        else:
            forced_end = False

        utterance_ended = trailing_silent or forced_end
        pcm = bytes(self._audio_buffer)
        if utterance_ended:
            body = (
                bytes(self._audio_buffer[:-tail_bytes])
                if trailing_silent and len(self._audio_buffer) > tail_bytes
                else bytes(self._audio_buffer)
            )
            if not body or not self._energy.buffer_has_speech(body):
                self._audio_buffer.clear()
                self._bytes_since_transcribe = 0
                self._reset_partial_state()
                return []
            pcm = body
        elif not self._energy.buffer_has_speech(pcm):
            if pending_seconds > 2.0:
                keep = int(0.5 * bytes_per_second)
                del self._audio_buffer[:-keep]
            self._bytes_since_transcribe = 0
            return []
        elif not self._energy.has_recent_speech(pcm) and not utterance_ended:
            return []

        now = time.monotonic()
        partial_interval = self._partial_interval_seconds()
        budget = get_partial_budget()
        if budget.enabled and not utterance_ended:
            budget.note_speaking(self._stream_key)
        partial_due = (
            partial_interval > 0
            and self._bytes_since_transcribe
            >= int(partial_interval * bytes_per_second)
            and (now - self._last_transcribe_time) >= partial_interval
        )
        if not (utterance_ended or partial_due):
            return []
        partial_pcm = pcm if utterance_ended else self._partial_window(pcm)
        if not utterance_ended and self._first_partial_too_short(partial_pcm):
            # Too little speech for a trustworthy first partial: keep the byte
            # counter and ask again on a later chunk (no GPU spent).
            return []
        if not utterance_ended and not budget.allow(self._stream_key, partial_interval):
            # Global partial budget exhausted for this speaker: keep the byte
            # counter so the next chunk asks again. Finals never get here.
            return []

        pending_bytes = self._bytes_since_transcribe
        self._bytes_since_transcribe = 0
        self._last_transcribe_time = now
        # Partials: the utterance tail up to stt.partial_window_seconds (default
        # 6 s, so a longer utterance is cut to its last seconds; _partial_window
        # also caps by max_utterance and audio_ctx); finals: the full utterance
        # body. A partial that does not cover the utterance must never override
        # the final (INV1, see _commit_final).
        infer_pcm = partial_pcm
        hypothesis = self._run_whisper(infer_pcm, is_final=utterance_ended)
        if hypothesis is None:
            # Partial skipped: a final (any session) holds the decoder. Keep the
            # last stable partial and the unconsumed byte count; the next
            # partial interval retries.
            self._bytes_since_transcribe += pending_bytes
            return []
        if utterance_ended:
            return self._commit_final(hypothesis)

        self._partial_covers_utterance = len(infer_pcm) == len(pcm)
        self._current_hypothesis = hypothesis
        if not hypothesis:
            # An empty decode breaks a confirmation chain: drop the held partial.
            self._held_partial = ""
            return []
        # Stability gate (INV6): hold a ghost-like rewrite until a later partial
        # agrees with it. Finals never pass through here.
        held, self._held_partial = self._held_partial, ""
        confirmed = bool(held) and token_jaccard(hypothesis, held) >= PARTIAL_CONFIRM_JACCARD
        if not confirmed and self._partial_is_unstable(hypothesis):
            self._held_partial = hypothesis
            self._current_hypothesis = self._emitted_partial
            self._note_partial_held()
            logger.info(
                "Partial held (unstable): %r vs last emitted %r",
                hypothesis[:80],
                self._emitted_partial[:80],
            )
            return []
        self._emitted_partial = hypothesis
        self._partial_emitted = True
        return [
            TranscriptionSegment(
                text=hypothesis,
                is_final=False,
                detected_language=self._locked_language
                or self._language_hint
                or "unknown",
            )
        ]

    def _commit_final(self, hypothesis: str) -> list[TranscriptionSegment]:
        """Commit the utterance as ``transcript:final`` and clear its buffer."""
        covered = self._partial_covers_utterance
        if hypothesis and self._current_hypothesis:
            if covered:
                hypothesis = prefer_stable_partial(self._current_hypothesis, hypothesis)
            else:
                # INV1: a partial from a window that missed the head of the
                # utterance must not replace the final decode of the whole body.
                logger.debug("Final kept over a partial that did not cover the utterance")
        if hypothesis:
            self._append_deduplicated(hypothesis)
        elif self._current_hypothesis:
            # Last good partial if the final window was rejected.
            logger.info(
                "final_rejected_partial_fallback covered=%s partial=%r",
                covered,
                self._current_hypothesis[:80],
            )
            self._append_deduplicated(self._current_hypothesis)
        committed = " ".join(self._transcript_parts).strip()
        self._transcript_parts.clear()
        self._reset_partial_state()
        self._audio_buffer.clear()
        if not committed:
            return []
        cadence = self._finalize_cadence_metrics()
        return [
            TranscriptionSegment(
                text=committed,
                is_final=True,
                detected_language=self._locked_language
                or self._language_hint
                or "unknown",
                cadence=cadence,
            )
        ]

    @property
    def idle_finalize_seconds(self) -> float:
        """Wall-clock gap without chunks that ends a pending utterance (0 = off)."""
        return max(0.0, float(getattr(self._config, "idle_finalize_seconds", 0.0)))

    def finalize_idle_utterance(self) -> list[TranscriptionSegment]:
        """Commit a pending utterance because the client stopped sending audio.

        Endpointing otherwise only advances on received audio (trailing
        silence), so a stalled uplink (network blip, throttled tab, a browser
        that stops emitting frames while the mic is silent) left the sentence
        open until the answer closed. Treat the gap like trailing silence: the
        whole buffered utterance is decoded and committed. No pending speech
        (empty buffer, silence/noise only) is a cheap no-op, and the stream
        stays open for the next utterance.
        """
        if not getattr(self, "_loaded", False) or getattr(self, "_model", None) is None:
            return []
        if not self._audio_buffer:
            return []
        pcm = bytes(self._audio_buffer)
        if not self._energy.buffer_has_speech(pcm):
            return []
        self._bytes_since_transcribe = 0
        self._last_transcribe_time = time.monotonic()
        hypothesis = self._run_whisper(pcm, is_final=True)
        if hypothesis is None:
            return []
        logger.info(
            "Idle finalize: no audio for >= %.2fs, committing %.2fs utterance",
            self.idle_finalize_seconds,
            len(pcm) / self._config.bytes_per_second,
        )
        return self._commit_final(hypothesis)

    def _finalize_cadence_metrics(self) -> dict[str, Any] | None:
        """Analyze cadence from the last final Whisper timing window."""
        timing = list(self._last_timing_segments)
        duration = float(self._last_audio_duration_sec or 0.0)
        if not timing:
            # Fallback: derive duration from committed text alone is not useful.
            self.last_cadence_metrics = None
            return None
        if duration <= 0:
            try:
                duration = max(
                    0.0,
                    float(timing[-1]["end"]) - float(timing[0]["start"]),
                )
            except (KeyError, TypeError, ValueError, IndexError):
                duration = 0.0
        metrics = analyze_speech_cadence(
            timing,
            duration,
            language=self._locked_language or self._language_hint,
        )
        self.last_cadence_metrics = metrics
        self._last_timing_segments = []
        self._last_audio_duration_sec = 0.0
        return metrics

    def _append_deduplicated(self, text: str) -> None:
        if not self._transcript_parts:
            self._transcript_parts.append(text)
            return
        previous_words = " ".join(self._transcript_parts).split()
        current_words = text.split()
        max_overlap = min(len(previous_words), len(current_words), 20)
        overlap = 0
        for size in range(max_overlap, 0, -1):
            previous_tail = [
                word.casefold().strip(".,!?;:") for word in previous_words[-size:]
            ]
            current_head = [
                word.casefold().strip(".,!?;:") for word in current_words[:size]
            ]
            if previous_tail == current_head:
                overlap = size
                break
        remainder = " ".join(current_words[overlap:]).strip()
        if remainder:
            self._transcript_parts.append(remainder)

