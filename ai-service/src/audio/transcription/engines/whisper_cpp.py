"""In-process whisper.cpp engine backend with a CT2-compatible surface.

Exposes ``transcribe(audio_f32, **kwargs) -> (segments, info)`` so
``WhisperTranscriptionEngine`` keeps its Partial/Final / language-lock logic.
A process-wide ``threading.Lock`` serializes C ``whisper_full`` calls (G1).

Priority: finals (utterance commits) always win. A partial decode never blocks
— it is skipped (``InferenceBusy``) whenever every model context is busy or a
final is already waiting, so one session's partial cadence can never delay
another session's committed transcript. Optionally ``K`` model contexts
(``WHISPER_STREAM_CONTEXTS``, default 1) can serve sessions in parallel.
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

PRIORITY_FINAL = "final"
PRIORITY_PARTIAL = "partial"

# Decode params an older/stricter pywhispercpp may reject; dropped on fallback.
# ``audio_ctx`` is the partial-only encoder context (STT_PARTIAL_AUDIO_CTX).
_OPTIONAL_DECODE_KEYS = (
    "entropy_thold",
    "logprob_thold",
    "temperature_inc",
    "audio_ctx",
)
# Per-call hygiene keys (INV2). Only a second, legacy-level fallback may drop
# them, and it always logs a WARNING naming each key: silently losing
# ``strategy`` makes beam_size a lie (final decode would stay greedy).
_LEGACY_DROP_KEYS = ("strategy", "beam_search", "max_tokens", "carry_initial_prompt")


class InferenceBusy(RuntimeError):
    """Raised for a partial decode skipped because a final has priority."""


class _InferenceGate:
    """Slot allocator over ``K`` per-context locks with final-first priority.

    * final: registers as waiting (which makes new partials back off), then
      blocks until any context lock is free.
    * partial: non-blocking; returns None when a final is waiting or every
      context is busy.

    With one context and no contention this is exactly the old ``with lock``.
    """

    def __init__(self, locks: list[threading.Lock]) -> None:
        if not locks:
            raise ValueError("at least one inference lock is required")
        self._locks = locks
        self._state = threading.Lock()
        self._finals_waiting = 0

    @property
    def locks(self) -> list[threading.Lock]:
        return self._locks

    @property
    def finals_waiting(self) -> int:
        with self._state:
            return self._finals_waiting

    def busy_for_partial(self) -> bool:
        """Cheap pre-check so callers can skip VAD/feature work for a partial."""
        with self._state:
            if self._finals_waiting:
                return True
        return all(lock.locked() for lock in self._locks)

    def _try_any(self) -> int | None:
        for index, lock in enumerate(self._locks):
            if lock.acquire(blocking=False):
                return index
        return None

    def acquire(self, priority: str = PRIORITY_FINAL) -> int | None:
        if priority == PRIORITY_PARTIAL:
            with self._state:
                if self._finals_waiting:
                    return None
            return self._try_any()

        with self._state:
            self._finals_waiting += 1
        try:
            if len(self._locks) == 1:
                self._locks[0].acquire()
                return 0
            while True:
                slot = self._try_any()
                if slot is not None:
                    return slot
                # K > 1: park briefly on one context, then rescan all of them.
                if self._locks[0].acquire(timeout=0.05):
                    return 0
        finally:
            with self._state:
                self._finals_waiting -= 1

    def release(self, slot: int) -> None:
        self._locks[slot].release()


# Gates are keyed by their first lock so every backend sharing a lock (all
# realtime stream copies share _INFER_LOCK; offline backends share theirs)
# also shares the "final waiting" signal.
_GATES: dict[int, tuple[threading.Lock, _InferenceGate]] = {}
_GATES_LOCK = threading.Lock()


def _gate_for(locks: list[threading.Lock]) -> _InferenceGate:
    if len(locks) > 1:
        return _InferenceGate(locks)
    lock = locks[0]
    with _GATES_LOCK:
        entry = _GATES.get(id(lock))
        if entry is None or entry[0] is not lock:
            entry = (lock, _InferenceGate([lock]))
            _GATES[id(lock)] = entry
        return entry[1]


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


def _strategy_enum(beam: int) -> Any | None:
    """whisper_sampling_strategy member for ``beam`` (None without the binding)."""
    try:
        import _pywhispercpp as pw  # type: ignore[import-untyped]

        strategy = pw.whisper_sampling_strategy
        if beam <= 1:
            return strategy.WHISPER_SAMPLING_GREEDY
        return strategy.WHISPER_SAMPLING_BEAM_SEARCH
    except Exception:  # noqa: BLE001 - host/unit-test env without whisper.cpp
        return None


def _applied_decode(model: Any) -> tuple[str, int | None]:
    """(strategy, beam_size) actually held by the model after a call."""
    try:
        params = model._params
        strategy = "beam_search" if "BEAM" in str(params.strategy).upper() else "greedy"
        bs = params.beam_search  # pybind exposes the struct as a dict
        beam = int(bs["beam_size"] if isinstance(bs, dict) else bs.beam_size)
        return strategy, beam
    except Exception:  # noqa: BLE001
        return "unknown", None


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
        extra_models: list[Any] | None = None,
    ) -> None:
        self._model = model
        self._models: list[Any] = [model, *(extra_models or [])]
        self._infer_lock = infer_lock or _INFER_LOCK
        locks = [self._infer_lock] + [threading.Lock() for _ in self._models[1:]]
        self._gate = _gate_for(locks)
        self.device = device

    @property
    def infer_lock(self) -> threading.Lock:
        return self._infer_lock

    @property
    def context_count(self) -> int:
        return len(self._models)

    def busy_for_partial(self) -> bool:
        """True when a partial decode would be skipped right now."""
        return self._gate.busy_for_partial()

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
        priority: str = PRIORITY_FINAL,
        audio_ctx: int = 0,
        max_tokens: int = 0,
        **_extra: Any,
    ) -> tuple[Iterable[WhisperSegment], WhisperInfo]:
        """Run whisper.cpp on a free model context; return CT2-shaped results.

        ``priority="partial"`` never waits: it raises ``InferenceBusy`` when a
        final is queued or all contexts are busy.

        pywhispercpp keeps ``_params`` on the model between calls and every
        realtime stream shares one model, so EVERY per-call parameter is
        assigned on EVERY call (INV2): strategy / beam_search, initial_prompt
        (``""`` when absent, never ``None``), carry_initial_prompt, audio_ctx
        and max_tokens. Nothing from a previous call or session survives.
        """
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
            # Per-call hygiene (INV2): always overwrite what a previous call set.
            "initial_prompt": initial_prompt or "",
            "carry_initial_prompt": False,
            "audio_ctx": max(0, int(audio_ctx or 0)),
            "max_tokens": max(0, int(max_tokens or 0)),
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

        beam = max(1, int(beam_size))
        # The sampling strategy is a decode PARAM (``whisper_full_params.strategy``);
        # the Model-level ``_sampling_strategy`` attribute is never read after init.
        strategy = _strategy_enum(beam)
        if strategy is not None:
            params["strategy"] = strategy
        else:
            logger.debug("whisper.cpp binding unavailable; sampling strategy not set")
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
        slot = self._gate.acquire(priority)
        if slot is None:
            raise InferenceBusy("whisper.cpp busy; partial decode skipped")
        model = self._models[slot]
        try:
            lock_wait_ms = (time.perf_counter() - lock_wait_start) * 1000.0
            if lock_wait_ms > 100:
                # finals_waiting > 0 here means every context is saturated; a
                # value that keeps growing is the capacity alarm.
                logger.info(
                    "whisper.cpp infer lock wait: %.0fms (priority=%s slot=%d "
                    "finals_waiting=%d contexts=%d)",
                    lock_wait_ms,
                    priority,
                    slot,
                    self._gate.finals_waiting,
                    len(self._models),
                )
            infer_started = time.perf_counter()
            if detect:
                try:
                    (lang, prob), all_probs = model.auto_detect_language(audio)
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

            # Never pass CT2-only compression_ratio_* — whisper_full_params has
            # no such field (it is not in ``params`` at all).
            run_params = dict(params)
            try:
                raw_segments = model.transcribe(
                    audio,
                    extract_probability=True,
                    **run_params,
                )
            except (TypeError, AttributeError):
                raw_segments = self._transcribe_fallback(model, audio, run_params)
            infer_ms = (time.perf_counter() - infer_started) * 1000.0
            if infer_ms > 1000:
                applied, applied_beam = _applied_decode(model)
                logger.info(
                    "whisper.cpp infer elapsed: %.0fms (device=%s strategy=%s beam=%s "
                    "requested_beam=%d priority=%s)",
                    infer_ms,
                    self.device,
                    applied,
                    applied_beam,
                    beam,
                    priority,
                )

            if not info.language and force_lang in ("vi", "en"):
                info.language = force_lang
                info.language_probability = 1.0
        finally:
            self._gate.release(slot)

        segments = [_map_segment(seg) for seg in (raw_segments or [])]
        return segments, info

    @staticmethod
    def _transcribe_fallback(model: Any, audio: Any, run_params: dict[str, Any]) -> Any:
        """Older / stricter pywhispercpp rejected a key: retry with fewer keys.

        Level 1 drops the optional threshold keys. Level 2 also drops the
        per-call hygiene keys and ALWAYS warns naming them: without
        ``strategy`` the final decode silently stays greedy.
        """
        stripped = [k for k in _OPTIONAL_DECODE_KEYS if k in run_params]
        if stripped:
            logger.warning(
                "whisper.cpp dropped decode thresholds %s "
                "(pywhispercpp TypeError/AttributeError fallback)",
                ",".join(stripped),
            )
        slim = {k: v for k, v in run_params.items() if k not in _OPTIONAL_DECODE_KEYS}
        try:
            return model.transcribe(audio, extract_probability=True, **slim)
        except (TypeError, AttributeError):
            lost = [k for k in _LEGACY_DROP_KEYS if k in slim]
            logger.warning(
                "whisper.cpp legacy fallback dropped decode params %s "
                "(pywhispercpp rejects them): beam_size may not take effect",
                ",".join(lost),
            )
            legacy = {k: v for k, v in slim.items() if k not in _LEGACY_DROP_KEYS}
            try:
                return model.transcribe(audio, extract_probability=True, **legacy)
            except (TypeError, AttributeError):
                return model.transcribe(audio, **legacy)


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
    hide_cuda_on_cpu: bool = True,
) -> Any:
    """Construct ``pywhispercpp.Model`` for the given GGML weights path.

    ``hide_cuda_on_cpu=False`` is for a secondary CPU model inside a process
    that also uses the GPU (offline STT next to live CUDA STT/TTS): mutating
    ``CUDA_VISIBLE_DEVICES`` there would hide the GPU from everything that
    initialises CUDA later in the same process.
    """
    import os

    # When running CPU-only, prevent pywhispercpp (compiled with CUDA support)
    # from trying to dlopen libcuda.so / libcublas.so at init time.
    if device != "cuda" and hide_cuda_on_cpu:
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
