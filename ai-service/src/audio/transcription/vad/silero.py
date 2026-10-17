"""Stateful Silero VAD adapter via onnxruntime (no torch).

Processes float32 PCM at 16 kHz in 512-sample (32 ms) windows. Silero v5+
ONNX requires a 64-sample context prefix (effective input 576), carrying both
LSTM state and context across chunks within an utterance. Reset only on
utterance / stream boundaries (G2).

Compatible with the common Silero v5/v6 ONNX graph:
  inputs:  input [1,576], state [2,1,128], sr int64
  outputs: output [1,1], stateN [2,1,128]
Also accepts separate h/c or hn/cn IO names when present.
"""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000
WINDOW_SAMPLES = 512  # 32 ms @ 16 kHz
CONTEXT_SAMPLES = 64  # Silero v5+ context prefix (see snakers4/silero-vad)
_STATE_SHAPE = (2, 1, 128)


def default_silero_onnx_path() -> Path:
    raw = os.environ.get("SILERO_VAD_ONNX", "").strip()
    if raw:
        return Path(raw)
    model_dir = os.environ.get("WHISPER_MODEL_DIR", "").strip()
    root = Path(model_dir) if model_dir else Path("./data/whisper-ggml")
    return root / "silero_vad.onnx"


# One ORT session per model file for the whole process. ``InferenceSession.run``
# is thread-safe and the graph is stateless — all LSTM state and the 64-sample
# context are explicit inputs/outputs held per ``SileroVadOnnx`` instance — so
# N concurrent streams no longer pay N copies of the session (10–20 MB each).
_SESSIONS: dict[str, Any] = {}
_SESSIONS_LOCK = threading.Lock()


def _shared_session(model_path: Path) -> Any | None:
    """Return the process-wide session for ``model_path`` (None if unusable).

    Failures are not cached so a model file that appears later is picked up by
    the next new stream (same as the old per-instance behaviour).
    """
    key = str(model_path)
    with _SESSIONS_LOCK:
        cached = _SESSIONS.get(key)
        if cached is not None:
            return cached
        try:
            import onnxruntime as ort  # type: ignore[import-untyped]
        except ImportError:
            logger.warning("onnxruntime not installed; Silero VAD disabled")
            return None
        if not model_path.is_file():
            logger.warning(
                "Silero ONNX missing at %s; vad_filter will no-op until present",
                model_path,
            )
            return None
        try:
            opts = ort.SessionOptions()
            opts.inter_op_num_threads = 1
            opts.intra_op_num_threads = 1
            session = ort.InferenceSession(
                key,
                sess_options=opts,
                providers=["CPUExecutionProvider"],
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("Failed to load Silero ONNX: %s", exc)
            return None
        _SESSIONS[key] = session
        logger.info("Silero VAD ONNX loaded from %s (shared session)", model_path)
        return session


def reset_shared_sessions_for_tests() -> None:
    with _SESSIONS_LOCK:
        _SESSIONS.clear()


class SileroVadOnnx:
    """Streaming Silero VAD; trims non-speech from a float32 utterance window."""

    def __init__(
        self,
        model_path: Path | str | None = None,
        *,
        threshold: float = 0.2,
        min_speech_duration_ms: int = 250,
        min_silence_duration_ms: int = 400,
        speech_pad_ms: int = 600,
    ) -> None:
        self.model_path = Path(model_path) if model_path else default_silero_onnx_path()
        self.threshold = float(threshold)
        self.min_speech_duration_ms = int(min_speech_duration_ms)
        self.min_silence_duration_ms = int(min_silence_duration_ms)
        self.speech_pad_ms = int(speech_pad_ms)
        self._session: Any | None = None
        self._state: Any | None = None  # (2, 1, 128) float32
        self._context: Any | None = None  # (CONTEXT_SAMPLES,) float32
        self._last_max_prob: float = 0.0
        self._load_failed = False

    @property
    def available(self) -> bool:
        self._ensure_session()
        return self._session is not None

    @property
    def last_max_prob(self) -> float:
        """Max speech probability from the most recent ``speech_timestamps`` run."""
        return self._last_max_prob

    def reset_state(self) -> None:
        """Clear LSTM + context — call on utterance / stream reset only."""
        self._state = None
        self._context = None
        self._last_max_prob = 0.0

    def _ensure_session(self) -> None:
        if self._session is not None or self._load_failed:
            return
        session = _shared_session(self.model_path)
        if session is None:
            self._load_failed = True
            return
        self._session = session

    def _zero_state(self) -> Any:
        import numpy as np  # type: ignore[import-untyped]

        return np.zeros(_STATE_SHAPE, dtype=np.float32)

    def _zero_context(self) -> Any:
        import numpy as np  # type: ignore[import-untyped]

        return np.zeros(CONTEXT_SAMPLES, dtype=np.float32)

    def _run_window(self, window: Any) -> float:
        """Run one 512-sample window (+64 context); update state; return prob."""
        import numpy as np  # type: ignore[import-untyped]

        assert self._session is not None
        if self._state is None:
            self._state = self._zero_state()
        if self._context is None:
            self._context = self._zero_context()

        chunk = np.asarray(window, dtype=np.float32).reshape(-1)
        if chunk.size < WINDOW_SAMPLES:
            padded = np.zeros(WINDOW_SAMPLES, dtype=np.float32)
            padded[: chunk.size] = chunk
            chunk = padded
        # Official Silero v5+ ONNX: concat prior 64 samples then the 512 window.
        x = np.concatenate([self._context, chunk[:WINDOW_SAMPLES]]).reshape(1, -1)
        sr = np.array(SAMPLE_RATE, dtype=np.int64)
        input_names = {inp.name for inp in self._session.get_inputs()}
        feeds: dict[str, Any] = {}

        if "input" in input_names:
            feeds["input"] = x
        else:
            feeds[next(iter(input_names))] = x

        if "sr" in input_names:
            feeds["sr"] = sr
        elif "sampling_rate" in input_names:
            feeds["sampling_rate"] = sr

        if "state" in input_names:
            feeds["state"] = self._state
        else:
            # Separate h/c inputs (some exported graphs).
            if "h" in input_names:
                feeds["h"] = self._state[0:1]
            if "c" in input_names:
                feeds["c"] = self._state[1:2]

        outs = self._session.run(None, feeds)
        out_names = [o.name for o in self._session.get_outputs()]
        name_to_val = dict(zip(out_names, outs))
        raw = float(np.asarray(outs[0]).reshape(-1)[0])
        # NaN/Inf never pass the threshold compare; treat as non-speech.
        prob = raw if raw == raw and abs(raw) != float("inf") else 0.0

        if "stateN" in name_to_val:
            self._state = np.asarray(name_to_val["stateN"], dtype=np.float32)
        elif "hn" in name_to_val and "cn" in name_to_val:
            hn = np.asarray(name_to_val["hn"], dtype=np.float32)
            cn = np.asarray(name_to_val["cn"], dtype=np.float32)
            self._state = np.concatenate(
                [hn.reshape(1, 1, -1), cn.reshape(1, 1, -1)], axis=0
            )
        elif len(outs) >= 2:
            nxt = np.asarray(outs[1], dtype=np.float32)
            if nxt.shape == _STATE_SHAPE or (nxt.ndim == 3 and nxt.shape[0] == 2):
                self._state = nxt

        # Carry last context_size samples of the *concatenated* input.
        self._context = x.reshape(-1)[-CONTEXT_SAMPLES:].copy()
        return prob

    def speech_timestamps(self, audio_f32: Any) -> list[tuple[int, int]]:
        """Return list of (start_sample, end_sample) speech regions."""
        import numpy as np  # type: ignore[import-untyped]

        self._ensure_session()
        audio = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
        self._last_max_prob = 0.0
        if audio.size == 0:
            return []
        if self._session is None:
            self._last_max_prob = 1.0
            return [(0, int(audio.size))]

        probs: list[float] = []
        for start in range(0, audio.size, WINDOW_SAMPLES):
            chunk = audio[start : start + WINDOW_SAMPLES]
            if chunk.size < WINDOW_SAMPLES:
                padded = np.zeros(WINDOW_SAMPLES, dtype=np.float32)
                padded[: chunk.size] = chunk
                chunk = padded
            probs.append(self._run_window(chunk))

        self._last_max_prob = max(probs) if probs else 0.0

        min_speech = int(self.min_speech_duration_ms * SAMPLE_RATE / 1000)
        min_silence = int(self.min_silence_duration_ms * SAMPLE_RATE / 1000)
        pad = int(self.speech_pad_ms * SAMPLE_RATE / 1000)

        regions: list[tuple[int, int]] = []
        in_speech = False
        speech_start = 0
        silence_run = 0

        for i, p in enumerate(probs):
            sample_i = i * WINDOW_SAMPLES
            if p >= self.threshold:
                if not in_speech:
                    in_speech = True
                    speech_start = sample_i
                silence_run = 0
            elif in_speech:
                silence_run += WINDOW_SAMPLES
                if silence_run >= min_silence:
                    end = max(speech_start + min_speech, sample_i - silence_run + WINDOW_SAMPLES)
                    if end - speech_start >= min_speech:
                        regions.append((speech_start, min(end, audio.size)))
                    in_speech = False
                    silence_run = 0

        if in_speech:
            end = audio.size
            if end - speech_start >= min_speech:
                regions.append((speech_start, end))

        if not regions and probs:
            logger.info(
                "Silero VAD found no speech in %.1fs (max_prob=%.3f threshold=%.2f)",
                audio.size / SAMPLE_RATE,
                self._last_max_prob,
                self.threshold,
            )

        padded: list[tuple[int, int]] = []
        for start, end in regions:
            s = max(0, start - pad)
            e = min(audio.size, end + pad)
            if padded and s <= padded[-1][1]:
                padded[-1] = (padded[-1][0], max(padded[-1][1], e))
            else:
                padded.append((s, e))
        return padded

    def trim_speech(self, audio_f32: Any) -> Any:
        """Concatenate padded speech regions; return original if VAD unavailable."""
        import numpy as np  # type: ignore[import-untyped]

        audio = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
        regions = self.speech_timestamps(audio)
        if not regions:
            return audio[:0]
        if len(regions) == 1 and regions[0] == (0, audio.size):
            return audio
        parts = [audio[s:e] for s, e in regions]
        return np.concatenate(parts) if parts else audio[:0]


def vad_from_config(vad_parameters: dict[str, Any] | None = None) -> SileroVadOnnx:
    params = dict(vad_parameters or {})
    return SileroVadOnnx(
        threshold=float(params.get("threshold", 0.2)),
        min_speech_duration_ms=int(params.get("min_speech_duration_ms", 250)),
        min_silence_duration_ms=int(params.get("min_silence_duration_ms", 400)),
        speech_pad_ms=int(params.get("speech_pad_ms", 600)),
    )
