"""Streaming STT configuration sourced exclusively from platform settings."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Sequence


SUPPORTED_LANGUAGES = ("vi", "en")

# large* still auto-downgrade on CPU; medium is allowed (slower realtime, user choice).
CPU_HEAVY_MODELS = frozenset(
    {
        "large",
        "large-v1",
        "large-v2",
        "large-v3",
        "distil-large-v2",
        "distil-large-v3",
    }
)
# Prefer base when a heavy model is forced onto CPU (e.g. CUDA unavailable).
CPU_FALLBACK_MODEL = "base"

# Cap speech_pad_ms — higher values add latency before Whisper sees audio.
MAX_SPEECH_PAD_MS = 600

_DEFAULT_VAD_PARAMETERS: dict[str, Any] = {
    # Region detect — stay under infer_min_vad_prob so edges are found, while
    # the hard gate (infer_min_vad_prob≥0.75) blocks breath / room chatter.
    "threshold": 0.55,
    "min_speech_duration_ms": 250,
    "max_speech_duration_s": float("inf"),
    "min_silence_duration_ms": 400,
    "speech_pad_ms": 600,
}

# Prefer NO sentence-style stem. Phrases like "IT interview." / "Professional
# IT interview." were being echoed by Whisper as the entire transcript
# (especially on short / noisy windows), drowning real candidate speech.
INITIAL_PROMPT_STEMS: dict[str, str] = {
    "en": "",
    "vi": "",
}

# Backward-compatible alias used by older imports/tests.
INITIAL_PROMPTS = INITIAL_PROMPT_STEMS

MAX_STT_HOTWORDS = 18

# No always-on role/title or HR-phrase priming. Whisper echoes any words in
# the initial prompt onto silence/noise ("kỹ sư phầng…"). Candidate answers are
# unpredictable, so lexical priming with guessed phrases hurts more than helps —
# transcript quality is fixed by offline full-WAV re-transcribe, not hotwords.
ROLE_ARCHITECTURE_HOTWORDS: tuple[str, ...] = ()
ROLE_ARCHITECTURE_HOTWORDS_VI: tuple[str, ...] = ()

def _clamp_vad_parameters(params: dict[str, Any]) -> dict[str, Any]:
    out = dict(params)
    pad = out.get("speech_pad_ms", MAX_SPEECH_PAD_MS)
    try:
        pad_i = int(pad)
    except (TypeError, ValueError):
        pad_i = MAX_SPEECH_PAD_MS
    out["speech_pad_ms"] = min(max(0, pad_i), MAX_SPEECH_PAD_MS)
    return out


def normalize_hotwords(hotwords: Sequence[str] | None, *, limit: int = MAX_STT_HOTWORDS) -> list[str]:
    """Dedupe and truncate hotwords for a stable Whisper initial_prompt."""
    if not hotwords:
        return []
    seen: set[str] = set()
    result: list[str] = []
    for raw in hotwords:
        token = re.sub(r"\s+", " ", str(raw or "").strip())
        if not token or len(token) > 40:
            continue
        key = token.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append(token)
        if len(result) >= limit:
            break
    return result


# Tech tokens of <=2 chars that are real terms (everything else that short is
# extraction junk such as "PV" / "CV").
TECH_SHORT_WHITELIST = frozenset({"AI", "UI", "UX", "QA", "CI", "CD", "DB", "OS", "JS", "TS", "Go"})

# English terms Vietnamese engineers say in the middle of Vietnamese sentences.
# Measured by the job-008 bench (variant P2): TER_cs 0.33 -> 0.20 on the
# synthetic corpus with no rise in ghost finals / non-speech finals.
SPOKEN_TECH_TERMS: tuple[str, ...] = (
    "debug", "deploy", "fix bug", "important", "frontend", "backend", "fullstack",
    "database", "API", "cache", "server", "log", "test case", "unit test", "merge",
    "commit", "refactor", "framework", "component", "production",
)


def clean_prompt_hotwords(hotwords: Sequence[str] | None, *, limit: int = MAX_STT_HOTWORDS) -> list[str]:
    """Hotwords fit for the prompt: deduped, no <=2-char junk, no >=3-word names."""
    kept = [
        w
        for w in normalize_hotwords(hotwords, limit=max(limit, len(hotwords or ())))
        if (len(w.replace(" ", "")) > 2 or w in TECH_SHORT_WHITELIST) and len(w.split()) < 3
    ]
    return kept[:limit]


def build_initial_prompt(
    language: str | None,
    hotwords: Sequence[str] | None = None,
) -> str:
    """Stable Whisper conditioning prompt: session keywords + spoken tech terms.

    Never use a sentence stem, job titles, or guessed HR phrases — Whisper echoes
    prompt words as the transcript on short/noisy windows. Session-specific
    hotwords (JD tech tokens, CV school/company names) are the context; a fixed
    short list of spoken English tech terms is appended only when the session has
    at least one hotword (measured, job 008 variant P2). No hotwords -> no prompt.
    Must stay stable for the stream lifetime to avoid prompt-cache churn.
    """
    del language  # reserved for future per-lang keyword shaping
    words = clean_prompt_hotwords(hotwords)
    if not words:
        return ""
    seen = {w.casefold() for w in words}
    words.extend(t for t in SPOKEN_TECH_TERMS if t.casefold() not in seen)
    return f"{', '.join(words)}."


@dataclass(frozen=True)
class StreamConfig:
    """Utterance pacing, energy floors, and Whisper decode thresholds."""

    vad_filter: bool = True
    vad_parameters: dict[str, Any] = field(
        default_factory=lambda: _clamp_vad_parameters(dict(_DEFAULT_VAD_PARAMETERS))
    )
    # Lower min window → Whisper sees speech sooner (less endpointing latency).
    min_transcribe_seconds: float = 0.8
    min_speech_seconds: float = 0.7
    # GPU partial cadence (seconds between partials).
    partial_interval_seconds: float = 0.9
    # CPU partials: slightly slower than GPU to stay realtime.
    cpu_partial_interval_seconds: float = 1.0
    # Partials only decode the recent tail — full utterance is for is_final only.
    partial_window_seconds: float = 6.0
    max_utterance_seconds: float = 16.0
    context_keep_seconds: float = 10.0
    # Leave a natural pause before finalizing an answer; the client adds its grace.
    trailing_silence_seconds: float = 1.5
    # Server-side endpointing guard: a pending utterance is committed when no
    # chunk arrives for this long (wall clock), as if trailing silence had
    # been received. Covers stalled uplinks; 0 disables (stt.idle_finalize_ms).
    idle_finalize_seconds: float = 1.8
    speech_rms: float = 350.0
    # Must stay ≤ speech_rms (clamped in from_db): an inverted pair made soft
    # speech count as "silence" and forced a final mid-answer.
    silence_rms: float = 300.0
    # Hard floor before GPU infer — below this is ambient noise / near-silence.
    # 350 (≈ -39 dBFS) keeps quiet / far-mic speakers; hallucinations on room
    # tone are handled by Silero + the phrase blocklist, not by energy alone.
    infer_min_rms: float = 350.0
    # Silero max speech probability across the window must clear this gate.
    # Real close-mic speech is typically ≥0.8–0.95; room chatter / scrapes
    # often sit 0.45–0.70 and previously leaked into Whisper as hallucinations.
    infer_min_vad_prob: float = 0.75
    # Mid-RMS ambient (hiss / far mic) with only middling VAD → skip before
    # GPU. Catches YouTube-CTA hallucinations at RMS~1300–1800 that cleared
    # the hard floor + infer_min_vad_prob=0.75 but were not real speech.
    weak_signal_rms_max: float = 1800.0
    weak_signal_min_vad_prob: float = 0.80
    # Drop short, very-loud bursts (chair scrape, bang) unless Silero is
    # extremely confident — energy alone must not open the Whisper path.
    noise_spike_rms: float = 2000.0
    noise_spike_max_sec: float = 1.2
    noise_spike_min_vad_prob: float = 0.85
    # Whisper decode gate (segment-level reject uses segment_no_speech_reject).
    # Raised from 0.6 so silence hallucinations abort inside whisper.cpp sooner.
    no_speech_threshold: float = 0.72
    # whisper.cpp entropy gate — high entropy ≈ gibberish / hallucination tokens.
    # 2.2 is tighter than the upstream 2.4 default (cuts KENI/JEMI noise loops).
    entropy_threshold: float = 2.2
    # Text compression ratio (computed by the engine with zlib — whisper.cpp
    # has no such field) above which a segment is flagged lowConfidence
    # (repetition-loop suspicion). Not a drop gate.
    compression_ratio_threshold: float = 2.4
    # Segment avg_logprob below this is passed to whisper.cpp as logprob_thold
    # and, in the engine, only drops the segment when its audio is silent;
    # otherwise the text is kept and marked lowConfidence.
    logprob_threshold: float = -1.0
    # avg_logprob below this marks a kept segment lowConfidence (contract P5).
    low_confidence_logprob: float = -0.8
    # Consecutive unigram/bigram repeats that mark a decode loop.
    repetition_max_repeat: int = 3
    # Beam search is the dominant CPU cost. Partials always use greedy (beam=1)
    # for snappy live captions; the committed final uses a small beam.
    beam_size: int = 5
    # When True (default) the session language hard-locks Whisper decode for the
    # whole stream — no auto-detect drift to pt/is/zh. Set STT_FORCE_LANGUAGE=false
    # only for rare bilingual debug (hint becomes a prior; lock on first confident
    # vi/en utterance).
    force_language: bool = True
    sample_rate: int = 16_000
    bytes_per_sample: int = 2

    @property
    def finalize_max_seconds(self) -> float:
        return self.max_utterance_seconds

    @property
    def bytes_per_second(self) -> int:
        return self.sample_rate * self.bytes_per_sample

    @classmethod
    def from_db(cls) -> "StreamConfig":
        """Build StreamConfig from platform_settings (DB-backed cfg).

        Reads from infrastructure.settings.cfg, populated from api-gateway
        /internal/settings. Its local snapshot has the same defaults as DB.
        This is called once at service startup; STT config is NOT hot-reloaded
        mid-stream (would break active audio sessions).
        """
        from infrastructure.settings import cfg  # avoid circular import at module load

        vad_params = _clamp_vad_parameters(
            {
                **_DEFAULT_VAD_PARAMETERS,
                "threshold": cfg.getfloat(
                    "stt.vad_threshold", _DEFAULT_VAD_PARAMETERS["threshold"]
                ),
                "min_speech_duration_ms": cfg.getint(
                    "stt.vad_min_speech_duration_ms",
                    _DEFAULT_VAD_PARAMETERS["min_speech_duration_ms"],
                ),
                "min_silence_duration_ms": cfg.getint(
                    "stt.vad_min_silence_duration_ms",
                    _DEFAULT_VAD_PARAMETERS["min_silence_duration_ms"],
                ),
                "speech_pad_ms": cfg.getint(
                    "stt.vad_speech_pad_ms", _DEFAULT_VAD_PARAMETERS["speech_pad_ms"]
                ),
            }
        )
        speech_rms = cfg.getfloat("stt.speech_rms", 350.0)
        return cls(
            vad_filter=True,  # VAD is always on
            vad_parameters=vad_params,
            cpu_partial_interval_seconds=cfg.getfloat("stt.cpu_partial_interval_seconds", 1.0),
            partial_interval_seconds=cfg.getfloat("stt.partial_interval_seconds", 0.9),
            partial_window_seconds=cfg.getfloat("stt.partial_window_seconds", 6.0),
            max_utterance_seconds=cfg.getfloat("stt.max_utterance_seconds", 16.0),
            trailing_silence_seconds=cfg.getfloat("stt.trailing_silence_seconds", 1.5),
            idle_finalize_seconds=max(0, cfg.getint("stt.idle_finalize_ms", 1800))
            / 1000.0,
            min_transcribe_seconds=cfg.getfloat("stt.min_transcribe_seconds", 0.8),
            speech_rms=speech_rms,
            silence_rms=min(cfg.getfloat("stt.silence_rms", 300.0), speech_rms),
            infer_min_rms=cfg.getfloat("stt.infer_min_rms", 350.0),
            infer_min_vad_prob=cfg.getfloat("stt.infer_min_vad_prob", 0.75),
            weak_signal_rms_max=cfg.getfloat("stt.weak_signal_rms_max", 1800.0),
            weak_signal_min_vad_prob=cfg.getfloat(
                "stt.weak_signal_min_vad_prob", 0.80
            ),
            noise_spike_rms=cfg.getfloat("stt.noise_spike_rms", 2000.0),
            noise_spike_max_sec=cfg.getfloat("stt.noise_spike_max_seconds", 1.2),
            noise_spike_min_vad_prob=cfg.getfloat(
                "stt.noise_spike_min_vad_prob", 0.85
            ),
            no_speech_threshold=cfg.getfloat("stt.no_speech_threshold", 0.72),
            entropy_threshold=cfg.getfloat("stt.entropy_threshold", 2.2),
            compression_ratio_threshold=cfg.getfloat(
                "stt.compression_ratio_threshold", 2.4
            ),
            logprob_threshold=cfg.getfloat("stt.logprob_threshold", -1.0),
            low_confidence_logprob=cfg.getfloat("stt.low_confidence_logprob", -0.8),
            repetition_max_repeat=max(2, cfg.getint("stt.repetition_max_repeat", 3)),
            beam_size=cfg.getint("stt.beam_size", 5),
            force_language=cfg.getbool("stt.force_language", True),
        )
