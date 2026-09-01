"""Streaming STT configuration (env-backed, immutable)."""

from __future__ import annotations

import os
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

def _env_bool(name: str, default: str = "false") -> bool:
    return os.environ.get(name, default).strip().lower() in ("1", "true", "yes")


def _env_float(name: str, default: str) -> float:
    return float(os.environ.get(name, default))


def _env_int(name: str, default: str) -> int:
    return int(os.environ.get(name, default))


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


def build_initial_prompt(
    language: str | None,
    hotwords: Sequence[str] | None = None,
) -> str:
    """Stable Whisper conditioning prompt: session JD/CV keywords only.

    Never use a sentence stem, job titles, or guessed HR phrases — Whisper echoes
    prompt words as the transcript on short/noisy windows. Only session-specific
    hotwords (JD tech tokens, CV school/company names) are legitimate context.
    Must stay stable for the stream lifetime to avoid prompt-cache churn.
    """
    del language  # reserved for future per-lang keyword shaping
    words = normalize_hotwords(hotwords, limit=MAX_STT_HOTWORDS)
    if not words:
        return ""
    return f"Keywords: {', '.join(words)}."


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
    # Dual-Timer formula: server 0.9s + client post-final grace 0.2s = 1.1s.
    trailing_silence_seconds: float = 0.9
    speech_rms: float = 350.0
    silence_rms: float = 500.0
    # Hard floor before GPU infer — below this is ambient noise / near-silence.
    # Raised from 400: real close-mic speech in prod logs is typically ≥3k–8k;
    # 400 let room hiss / soft garbage reach whisper.cpp.
    infer_min_rms: float = 1000.0
    # Silero max speech probability across the window must clear this gate.
    # Real close-mic speech is typically ≥0.8–0.95; room chatter / scrapes
    # often sit 0.45–0.70 and previously leaked into Whisper as hallucinations.
    infer_min_vad_prob: float = 0.75
    # Mid-RMS ambient (hiss / far mic) with only middling VAD → skip before
    # GPU. Catches YouTube-CTA hallucinations at RMS~1300–1800 that cleared
    # the hard floor + infer_min_vad_prob=0.75 but were not real speech.
    weak_signal_rms_max: float = 1800.0
    weak_signal_min_vad_prob: float = 0.90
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
    compression_ratio_threshold: float = 1.9
    # Segment avg_logprob floor — noise hallucinations are usually << −1.0.
    # Soft-keep exceptions were removed; low confidence never reaches RouteNextTurn.
    logprob_threshold: float = -1.0
    # Only drop segments that are almost certainly non-speech (was 0.7 — too eager).
    segment_no_speech_reject: float = 0.85
    # Beam search is the dominant CPU cost. Partials use greedy (beam=1) for
    # snappy live captions; the committed final uses a small beam for accuracy.
    beam_size: int = 2
    partial_beam_size: int = 1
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
    def from_env(cls) -> StreamConfig:
        vad_params = _clamp_vad_parameters(dict(_DEFAULT_VAD_PARAMETERS))
        return cls(
            vad_filter=_env_bool("STT_VAD_FILTER", "true"),
            vad_parameters=vad_params,
            cpu_partial_interval_seconds=cfg.getfloat(
                "stt.cpu_partial_interval_seconds", 0.0
            ),
            partial_interval_seconds=cfg.getfloat("stt.partial_interval_seconds", 2.0),
            partial_window_seconds=cfg.getfloat("stt.partial_window_seconds", 6.0),
            max_utterance_seconds=_env_float("STT_MAX_UTTERANCE_SECONDS", "16"),
            trailing_silence_seconds=_env_float("STT_TRAILING_SILENCE_SECONDS", "0.9"),
            min_transcribe_seconds=cfg.getfloat("stt.min_transcribe_seconds", 1.0),
            speech_rms=_env_float("STT_SPEECH_RMS", "350"),
            silence_rms=cfg.getfloat("stt.silence_rms", 500.0),
            infer_min_rms=_env_float("STT_INFER_MIN_RMS", "1000"),
            infer_min_vad_prob=_env_float("STT_INFER_MIN_VAD_PROB", "0.75"),
            weak_signal_rms_max=_env_float("STT_WEAK_SIGNAL_RMS_MAX", "1800"),
            weak_signal_min_vad_prob=_env_float(
                "STT_WEAK_SIGNAL_MIN_VAD_PROB", "0.90"
            ),
            noise_spike_rms=_env_float("STT_NOISE_SPIKE_RMS", "2000"),
            noise_spike_max_sec=_env_float("STT_NOISE_SPIKE_MAX_SEC", "1.2"),
            noise_spike_min_vad_prob=_env_float(
                "STT_NOISE_SPIKE_MIN_VAD_PROB", "0.85"
            ),
            no_speech_threshold=_env_float("STT_NO_SPEECH_THRESHOLD", "0.72"),
            entropy_threshold=_env_float("STT_ENTROPY_THRESHOLD", "2.2"),
            compression_ratio_threshold=_env_float(
                "STT_COMPRESSION_RATIO_THRESHOLD", "1.9"
            ),
            logprob_threshold=_env_float("STT_LOGPROB_THRESHOLD", "-1.0"),
            segment_no_speech_reject=_env_float(
                "STT_SEGMENT_NO_SPEECH_REJECT", "0.85"
            ),
            beam_size=_env_int("STT_BEAM_SIZE", "2"),
            partial_beam_size=_env_int("STT_PARTIAL_BEAM_SIZE", "1"),
            force_language=_env_bool("STT_FORCE_LANGUAGE", "true"),
        )

    @classmethod
    def from_db(cls) -> "StreamConfig":
        """Build StreamConfig from platform_settings (DB-backed cfg).

        Reads from config_loader.cfg which is populated from api-gateway
        /internal/settings. Falls back to from_env() if cfg is not yet loaded.
        This is called once at service startup; STT config is NOT hot-reloaded
        mid-stream (would break active audio sessions).
        """
        from config_loader import cfg  # local import to avoid circular at module load

        vad_params = _clamp_vad_parameters(dict(_DEFAULT_VAD_PARAMETERS))
        return cls(
            vad_filter=True,  # VAD is always on
            vad_parameters=vad_params,
            cpu_partial_interval_seconds=_env_float("STT_CPU_PARTIAL_INTERVAL", "1.0"),
            partial_interval_seconds=_env_float("STT_PARTIAL_INTERVAL", "0.9"),
            partial_window_seconds=_env_float("STT_PARTIAL_WINDOW_SECONDS", "6.0"),
            max_utterance_seconds=cfg.getfloat("stt.max_utterance_seconds", 16.0),
            trailing_silence_seconds=cfg.getfloat("stt.trailing_silence_seconds", 0.9),
            min_transcribe_seconds=_env_float("STT_MIN_TRANSCRIBE_SECONDS", "0.8"),
            speech_rms=cfg.getfloat("stt.speech_rms", 350.0),
            silence_rms=_env_float("STT_SILENCE_RMS", "500"),
            infer_min_rms=cfg.getfloat("stt.infer_min_rms", 1000.0),
            infer_min_vad_prob=cfg.getfloat("stt.infer_min_vad_prob", 0.75),
            weak_signal_rms_max=cfg.getfloat("stt.weak_signal_rms_max", 1800.0),
            weak_signal_min_vad_prob=cfg.getfloat(
                "stt.weak_signal_min_vad_prob", 0.90
            ),
            noise_spike_rms=cfg.getfloat("stt.noise_spike_rms", 2000.0),
            noise_spike_max_sec=cfg.getfloat("stt.noise_spike_max_seconds", 1.2),
            noise_spike_min_vad_prob=cfg.getfloat(
                "stt.noise_spike_min_vad_prob", 0.85
            ),
            no_speech_threshold=cfg.getfloat("stt.no_speech_threshold", 0.72),
            entropy_threshold=cfg.getfloat("stt.entropy_threshold", 2.2),
            compression_ratio_threshold=cfg.getfloat(
                "stt.compression_ratio_threshold", 1.9
            ),
            logprob_threshold=cfg.getfloat("stt.logprob_threshold", -1.0),
            segment_no_speech_reject=cfg.getfloat("stt.segment_no_speech_reject", 0.85),
            beam_size=cfg.getint("stt.beam_size", 2),
            partial_beam_size=cfg.getint("stt.partial_beam_size", 1),
            force_language=cfg.getbool("stt.force_language", True),
        )
