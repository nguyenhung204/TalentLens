"""In-process whisper.cpp backend (pywhispercpp) with CT2-compatible surface.

Exposes ``transcribe(audio_f32, **kwargs) -> (segments, info)`` so
``WhisperTranscriptionEngine`` keeps its Partial/Final / language-lock logic.
A process-wide ``threading.Lock`` serializes C ``whisper_full`` calls (G1).
"""

from __future__ import annotations

import logging
import math
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Iterable

logger = logging.getLogger(__name__)

# Shared across all stream engine copies that reuse one loaded Model.
_INFER_LOCK = threading.Lock()


@dataclass
class WhisperSegment:
    """CT2-shaped segment for hypothesis gates in whisper_engine."""

    text: str
    no_speech_prob: float = 0.0
    avg_logprob: float = -0.2
    start: float = 0.0
    end: float = 0.0
    probability: float = float("nan")
    # Centisecond stamps from whisper.cpp (preserved for offline word chapters).
    t0: int | None = None
    t1: int | None = None


@dataclass
class WhisperInfo:
    """Language detection metadata (CT2 TranscriptionInfo analogue)."""

    language: str | None = None
    language_probability: float = 0.0
    all_language_probs: list[tuple[str, float]] = field(default_factory=list)


def _prob_to_logprob(probability: float) -> float:
    if probability != probability:  # NaN
        return -0.2
    p = min(max(float(probability), 1e-9), 1.0)
    return math.log(p)


class WhisperCppBackend:
    """Thin adapter around ``pywhispercpp.Model``."""

    def __init__(
        self,
        model: Any,
        *,
        infer_lock: threading.Lock | None = None,
        device: str = "cpu",
    ) -> None:
        self._model = model
        self._infer_lock = infer_lock or _INFER_LOCK
        self.device = device

    @property
    def infer_lock(self) -> threading.Lock:
        return self._infer_lock

    def transcribe(
        self,
        audio_input: Any,
        *,
        language: str | None = None,
        beam_size: int = 1,
        vad_filter: bool = False,  # noqa: ARG002 — handled upstream via Silero ONNX
        vad_parameters: dict[str, Any] | None = None,  # noqa: ARG002
        condition_on_previous_text: bool = False,
        compression_ratio_threshold: float = 2.4,  # noqa: ARG002 — CT2-only, not on whisper.cpp
        no_speech_threshold: float = 0.72,
        entropy_threshold: float = 2.4,
        log_prob_threshold: float = -1.0,
        temperature: float = 0.0,  # noqa: ARG002
        initial_prompt: str | None = None,
        **_extra: Any,
    ) -> tuple[Iterable[WhisperSegment], WhisperInfo]:
        """Run whisper.cpp under ``_infer_lock``; return CT2-shaped results."""
        import numpy as np  # type: ignore[import-untyped]

        audio = np.asarray(audio_input, dtype=np.float32).reshape(-1)
        if audio.size == 0:
            return [], WhisperInfo()

        params: dict[str, Any] = {
            "print_progress": False,
            "print_realtime": False,
            "print_timestamps": False,
            "print_special": False,
            "no_speech_thold": float(no_speech_threshold),
            "entropy_thold": float(entropy_threshold),
            # logprob floor — pywhispercpp maps this onto whisper_full_params.
            "logprob_thold": float(log_prob_threshold),
            "temperature": 0.0,
            # Disable temperature fallback retries on failed decode (noise spikes).
            "temperature_inc": 0.0,
            "single_segment": False,
            # Always isolate turns — never feed prior decode text as context.
            "no_context": True,
            "condition_on_previous_text": False,
        }
        # Offline word-level pass may pass max_len=1 / word_thold / print_timestamps.
        for key, value in _extra.items():
            if value is not None:
                params[key] = value
        # Defensive: even if a caller passes True, keep no_context on.
        if condition_on_previous_text:
            logger.debug(
                "Ignoring condition_on_previous_text=True; forcing no_context"
            )
        if initial_prompt:
            params["initial_prompt"] = initial_prompt
            params["carry_initial_prompt"] = False

        beam = max(1, int(beam_size))
        if beam <= 1:
            params["params_sampling_strategy"] = 0
        else:
            # Non-zero strategy selects beam search in pywhispercpp.
            params["params_sampling_strategy"] = 1
            params["beam_search"] = {"beam_size": beam, "patience": -1.0}

        info = WhisperInfo()
        # Gate 2: when session language is vi/en, never run C++ language ID
        # (saves 100–200ms and blocks pt/is/zh hallucinations).
        force_lang = (language or "").strip().lower() or None
        if force_lang in ("vi", "en"):
            params["language"] = force_lang
            params["detect_language"] = False
            detect = False
        else:
            # Unlocked / bilingual-debug path only.
            params["language"] = ""
            params["detect_language"] = True
            detect = True

        lock_wait_start = time.perf_counter()
        with self._infer_lock:
            lock_wait_ms = (time.perf_counter() - lock_wait_start) * 1000.0
            if lock_wait_ms > 100:
                logger.info("whisper.cpp infer lock wait: %.0fms", lock_wait_ms)
            infer_started = time.perf_counter()
            if detect:
                try:
                    (lang, prob), all_probs = self._model.auto_detect_language(audio)
                    info.language = str(lang) if lang else None
                    info.language_probability = float(prob)
                    if isinstance(all_probs, dict):
                        info.all_language_probs = [
                            (str(k), float(v)) for k, v in all_probs.items()
                        ]
                    if info.language:
                        params["language"] = info.language
                        params["detect_language"] = False
                except Exception as exc:  # noqa: BLE001
                    logger.warning("whisper.cpp language detect failed: %s", exc)

            # Drop keys that _set_params rejects. Never pass CT2-only
            # compression_ratio_* — whisper_full_params has no such field.
            run_params = {
                k: v
                for k, v in params.items()
                if k
                not in (
                    "params_sampling_strategy",
                    "condition_on_previous_text",
                )
            }
            strategy = params.get("params_sampling_strategy", 0)
            try:
                # Re-apply sampling strategy on the live model when supported.
                if hasattr(self._model, "_sampling_strategy") and hasattr(
                    self._model, "_params"
                ):
                    self._apply_sampling_strategy(beam, strategy)

                raw_segments = self._model.transcribe(
                    audio,
                    extract_probability=True,
                    **run_params,
                )
            except (TypeError, AttributeError):
                # Older / stricter pywhispercpp: drop optional thold keys.
                stripped = [
                    k
                    for k in (
                        "entropy_thold",
                        "logprob_thold",
                        "temperature_inc",
                    )
                    if k in run_params
                ]
                if stripped:
                    logger.warning(
                        "whisper.cpp dropped decode thresholds %s "
                        "(pywhispercpp TypeError/AttributeError fallback)",
                        ",".join(stripped),
                    )
                slim = {
                    k: v
                    for k, v in run_params.items()
                    if k
                    not in (
                        "entropy_thold",
                        "logprob_thold",
                        "temperature_inc",
                    )
                }
                try:
                    raw_segments = self._model.transcribe(
                        audio, extract_probability=True, **slim
                    )
                except (TypeError, AttributeError):
                    raw_segments = self._model.transcribe(audio, **slim)
            infer_ms = (time.perf_counter() - infer_started) * 1000.0
            if infer_ms > 1000:
                logger.info(
                    "whisper.cpp infer elapsed: %.0fms (device=%s beam=%d)",
                    infer_ms,
                    self.device,
                    beam,
                )

            if not info.language and force_lang in ("vi", "en"):
                info.language = force_lang
                info.language_probability = 1.0

        segments = [_map_segment(seg) for seg in (raw_segments or [])]
        return segments, info

    def _apply_sampling_strategy(self, beam: int, strategy: int) -> None:
        """Best-effort beam/greedy switch on the underlying C params."""
        try:
            import _pywhispercpp as pw  # type: ignore[import-untyped]

            if strategy == 0:
                self._model._sampling_strategy = (
                    pw.whisper_sampling_strategy.WHISPER_SAMPLING_GREEDY
                )
            else:
                self._model._sampling_strategy = (
                    pw.whisper_sampling_strategy.WHISPER_SAMPLING_BEAM_SEARCH
                )
                if hasattr(self._model._params, "beam_search"):
                    bs = self._model._params.beam_search
                    if hasattr(bs, "beam_size"):
                        bs.beam_size = beam
        except Exception:  # noqa: BLE001
            pass


def _map_segment(seg: Any) -> WhisperSegment:
    text = str(getattr(seg, "text", "") or "").strip()
    probability = float(getattr(seg, "probability", float("nan")))
    t0 = getattr(seg, "t0", 0) or 0
    t1 = getattr(seg, "t1", 0) or 0
    # whisper.cpp timestamps are in centiseconds.
    start = float(t0) / 100.0
    end = float(t1) / 100.0
    avg_logprob = _prob_to_logprob(probability)
    # No dedicated no_speech_prob on Segment — treat empty/low-prob as speechy
    # enough for engine gates (RMS + hypothesis filters still apply).
    no_speech = 0.0 if text else 1.0
    if probability == probability and probability < 0.15 and text:
        no_speech = 0.5
    return WhisperSegment(
        text=text,
        no_speech_prob=no_speech,
        avg_logprob=avg_logprob,
        start=start,
        end=end,
        probability=probability,
        t0=int(t0) if t0 is not None else None,
        t1=int(t1) if t1 is not None else None,
    )


def load_pywhisper_model(
    model_path: str,
    *,
    device: str = "cpu",
    n_threads: int | None = None,
) -> Any:
    """Construct ``pywhispercpp.Model`` for the given GGML weights path."""
    import os

    # When running CPU-only, prevent pywhispercpp (compiled with CUDA support)
    # from trying to dlopen libcuda.so / libcublas.so at init time.
    if device != "cuda":
        os.environ.setdefault("CUDA_VISIBLE_DEVICES", "-1")
        os.environ.setdefault("GGML_CUDA_NO_PINNED", "1")

    from pywhispercpp.model import Model  # type: ignore[import-untyped]

    kwargs: dict[str, Any] = {
        "print_progress": False,
        "print_realtime": False,
        "print_timestamps": False,
        "print_special": False,
        "context_params": {"use_gpu": device == "cuda"},
    }
    if n_threads is not None:
        kwargs["n_threads"] = int(n_threads)
    return Model(model_path, **kwargs)
