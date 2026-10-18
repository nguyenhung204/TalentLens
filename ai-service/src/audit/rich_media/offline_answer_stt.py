"""Assembly-time offline re-transcription of one answer WAV.

Same session hotwords as the live stream (stable ``Keywords:`` prompt), Silero
VAD before decoding (whisper.cpp has no built-in VAD filter), no conditioning
on previous text, and the model from ``ASSEMBLE_OFFLINE_WHISPER_MODEL``
(default: the rich-media model, sharing its cached backend).
"""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any, Sequence

from .offline_backend import assemble_offline_whisper_model, get_offline_whisper_backend

logger = logging.getLogger(__name__)

# Offline favours recall (post-interview, not latency bound); the phrase
# blocklist and loop filters below still reject silence hallucinations.
OFFLINE_VAD_PARAMETERS: dict[str, Any] = {
    "threshold": 0.35,
    "min_speech_duration_ms": 250,
    "min_silence_duration_ms": 600,
    "speech_pad_ms": 400,
}
OFFLINE_BEAM_SIZE = 5


def _load_wav_f32(path: Path) -> Any:
    from audio.clip_guard import read_pcm16

    return read_pcm16(Path(path)).astype("float32") / 32768.0


def _vad_trim(audio: Any) -> Any:
    """Speech regions only; returns the input unchanged if VAD is unavailable."""
    try:
        from audio.transcription.vad.silero import vad_from_config

        return vad_from_config(OFFLINE_VAD_PARAMETERS).trim_speech(audio)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Offline VAD unavailable, decoding full answer: %s", exc)
        return audio


def transcribe_answer_offline(
    wav_path: Path,
    *,
    language: str | None = None,
    hotwords: Sequence[str] | None = None,
    model_name: str | None = None,
) -> str:
    """Full-answer offline transcript ("" when silent, failed or degenerate)."""
    from audio.transcription.config import build_initial_prompt
    from audio.transcription.hypothesis import is_degenerate_hypothesis

    backend = get_offline_whisper_backend(model_name or assemble_offline_whisper_model())
    if backend is None:
        return ""
    audio = _load_wav_f32(wav_path)
    if audio.size == 0:
        return ""
    speech = _vad_trim(audio)
    if speech.size == 0:
        logger.info("Offline answer STT: no speech regions (VAD)")
        return ""
    lang = language if language in ("vi", "en") else None
    try:
        segments, _info = backend.transcribe(
            speech,
            language=lang,
            beam_size=OFFLINE_BEAM_SIZE,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=build_initial_prompt(lang, hotwords) or None,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Offline answer transcribe failed: %s", exc)
        return ""
    joined = re.sub(
        r"\s+",
        " ",
        " ".join(str(getattr(seg, "text", "") or "") for seg in segments or []),
    ).strip()
    if joined and is_degenerate_hypothesis(joined):
        logger.info("Offline answer text rejected (degenerate/hallucination): %s", joined[:120])
        return ""
    return joined
