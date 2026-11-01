"""Lazy whisper.cpp (GGML) model loading via pywhispercpp."""

from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path

from infrastructure.settings import cfg
from ..config import CPU_FALLBACK_MODEL, CPU_HEAVY_MODELS
from ..device import is_cuda_runtime_error, is_missing_model_error
from .whisper_cpp import WhisperCppBackend, load_pywhisper_model

logger = logging.getLogger(__name__)

# Alias → ggml filename (ggml- prefix + .bin).
_MODEL_ALIASES: dict[str, str] = {
    "tiny": "ggml-tiny.bin",
    "base": "ggml-base.bin",
    "small": "ggml-small.bin",
    "medium": "ggml-medium.bin",
    "large": "ggml-large-v3.bin",
    "large-v1": "ggml-large-v1.bin",
    "large-v2": "ggml-large-v2.bin",
    "large-v3": "ggml-large-v3.bin",
    "large-v3-turbo": "ggml-large-v3-turbo.bin",
    "large-v3-turbo-q5_0": "ggml-large-v3-turbo-q5_0.bin",
    "distil-large-v2": "ggml-large-v3.bin",
    "distil-large-v3": "ggml-large-v3.bin",
}

# Heavy quantized aliases still too slow for realtime CPU partials.
_CPU_HEAVY_ALIASES = CPU_HEAVY_MODELS | frozenset(
    {
        "large-v3-turbo",
        "large-v3-turbo-q5_0",
        "medium",
    }
)


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    try:
        return float(raw) if raw else default
    except ValueError:
        return default


# Failed loads are retried with exponential backoff instead of on every audio
# chunk (each retry used to re-run the whole GGML/CUDA init on the hot path).
LOAD_RETRY_BASE_SECONDS = _env_float("WHISPER_LOAD_RETRY_BASE_SECONDS", 15.0)
LOAD_RETRY_MAX_SECONDS = _env_float("WHISPER_LOAD_RETRY_MAX_SECONDS", 60.0)


def stream_context_count() -> int:
    """WHISPER_STREAM_CONTEXTS: model contexts for realtime STT (default 1).

    Each context is a full copy of the weights in (V)RAM. Keep 1 unless the GPU
    has headroom; with >1, finals from different sessions decode in parallel.
    """
    raw = os.environ.get("WHISPER_STREAM_CONTEXTS", "").strip()
    try:
        return max(1, min(8, int(raw))) if raw else 1
    except ValueError:
        return 1


def default_model_dir() -> Path:
    raw = os.environ.get("WHISPER_MODEL_DIR", "").strip()
    if raw:
        return Path(raw)
    return Path("./data/whisper-ggml")


def resolve_ggml_path(model_name: str, model_dir: Path | None = None) -> Path:
    """Map WHISPER_MODEL alias / filename / absolute path → GGML file path."""
    name = (model_name or "base").strip()
    if name.endswith(".en"):
        name = name[: -len(".en")]

    candidate = Path(name)
    if candidate.is_file():
        return candidate.resolve()

    root = model_dir or default_model_dir()
    if name.endswith(".bin"):
        return (root / name).resolve()

    filename = _MODEL_ALIASES.get(name)
    if filename is None:
        # Accept bare stems like "ggml-base" or unknown aliases as ggml-{name}.bin
        stem = name if name.startswith("ggml-") else f"ggml-{name}"
        if not stem.endswith(".bin"):
            stem = f"{stem}.bin"
        filename = stem
    return (root / filename).resolve()


def resolve_available_ggml_path(
    model_name: str,
    model_dir: Path | None = None,
) -> tuple[str, Path]:
    """Resolve the exact requested GGML model.

    Live STT must never silently substitute a smaller model: that creates a
    plausible-looking but materially worse transcript. A missing model is an
    operational error and must be surfaced explicitly.
    """
    requested = (model_name or "large-v3-turbo-q5_0").strip()
    path = resolve_ggml_path(requested, model_dir)
    if path.is_file():
        return requested, path

    raise FileNotFoundError(
        f"Whisper GGML model not found: {path} "
        f"(WHISPER_MODEL={requested!r}, WHISPER_MODEL_DIR={model_dir or default_model_dir()})"
    )


class WhisperModelLoader:
    """Owns model identity + device; constructs WhisperCppBackend on demand."""

    def __init__(
        self,
        model_name: str,
        device: str,
        compute_type: str,
        infer_lock: threading.Lock | None = None,
        *,
        allow_cpu_heavy: bool = False,
        model_dir: Path | None = None,
        hide_cuda_on_cpu: bool = True,
    ) -> None:
        # Explicit weights directory (offline callers) instead of mutating the
        # process-wide WHISPER_MODEL_DIR that live STT and Silero also read.
        self.model_dir = model_dir
        self.hide_cuda_on_cpu = hide_cuda_on_cpu
        # Optional dedicated inference lock. Offline/rich-media callers pass their
        # own lock so a slow CPU pass never blocks the realtime GPU stream engines
        # (which share the module-wide default lock in WhisperCppBackend).
        self.infer_lock = infer_lock
        self.allow_cpu_heavy = allow_cpu_heavy
        if model_name.endswith(".en"):
            model_name = model_name[: -len(".en")]
        if device == "cpu" and model_name in _CPU_HEAVY_ALIASES and not self.allow_cpu_heavy:
            logger.warning(
                "WHISPER_MODEL=%s is too slow for realtime on CPU; "
                "downgrading to '%s'. Use docker-compose.gpu.yml for large models.",
                model_name,
                CPU_FALLBACK_MODEL,
            )
            model_name = CPU_FALLBACK_MODEL
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type
        self.model: WhisperCppBackend | None = None
        self.loaded = False
        self.model_path: Path | None = None
        self.load_failures = 0
        self._next_retry_at = 0.0

    def retry_allowed(self) -> bool:
        """False while a previous failed load is still in its backoff window."""
        return self.loaded or time.monotonic() >= self._next_retry_at

    def record_attempt(self, success: bool) -> None:
        if success:
            self.load_failures = 0
            self._next_retry_at = 0.0
            return
        self.load_failures += 1
        delay = min(
            LOAD_RETRY_MAX_SECONDS,
            LOAD_RETRY_BASE_SECONDS * (2 ** min(self.load_failures - 1, 10)),
        )
        self._next_retry_at = time.monotonic() + delay
        logger.warning(
            "whisper.cpp model '%s' not loaded (failure #%d); next retry in %.0fs",
            self.model_name,
            self.load_failures,
            delay,
        )

    def load(self) -> None:
        """Load whisper.cpp weights; live STT never silently falls back to CPU."""
        try:
            import pywhispercpp  # noqa: F401  # type: ignore[import-untyped]
        except ImportError:
            logger.warning(
                "pywhispercpp is not installed; transcription will return empty results"
            )
            return

        if self.device == "cuda":
            from ..device import cuda_is_available

            if not cuda_is_available():
                logger.error(
                    "CUDA requested for live STT but no GPU is visible. "
                    "Set Admin setting stt.device=cpu (or auto) for CPU fallback."
                )
                raise RuntimeError(
                    "CUDA is required for live STT but no GPU is visible. "
                    "Set Admin setting stt.device=cpu for CPU mode."
                )

        try:
            self.model = self.instantiate(self.model_name)
            self.loaded = True
            logger.info(
                "whisper.cpp model '%s' loaded successfully (device=%s, path=%s)",
                self.model_name,
                self.device,
                self.model_path,
            )
        except Exception as exc:
            logger.error(
                "Failed to load whisper.cpp model '%s' on %s: %s",
                self.model_name,
                self.device,
                exc,
                exc_info=True,
            )
            if is_missing_model_error(exc):
                logger.error(
                    "GGML weights missing for WHISPER_MODEL=%s under WHISPER_MODEL_DIR=%s. "
                    "Place ggml-*.bin files in that directory (see .env.example).",
                    self.model_name,
                    default_model_dir(),
                )
                return
            if not is_cuda_runtime_error(exc):
                # Unknown error — not missing model, not CUDA — give up.
                return
            # GPU is mandatory for live STT; surface CUDA failures instead of
            # masking them by silently switching to CPU.
            raise RuntimeError(
                f"CUDA Whisper initialization failed for {self.model_name}. "
                f"Set Admin setting stt.device=cpu for CPU fallback mode."
            ) from exc

    def _load_kwargs(self) -> dict[str, bool]:
        # Only pass the flag when it deviates from the loader's default.
        return {} if self.hide_cuda_on_cpu else {"hide_cuda_on_cpu": False}

    def instantiate(self, model_name: str) -> WhisperCppBackend:
        """Construct WhisperCppBackend from a resolved GGML path."""
        resolved_name, path = resolve_available_ggml_path(model_name, self.model_dir)
        self.model_name = resolved_name
        self.model_path = path
        n_threads = cfg.getint("stt.cpu_threads", 0)
        raw = load_pywhisper_model(
            str(path),
            device=self.device,
            n_threads=n_threads or None,
            **self._load_kwargs(),
        )
        extra_models = []
        # Only the shared realtime backend gets a context pool; offline callers
        # pass their own lock and stay single-context.
        contexts = stream_context_count() if self.infer_lock is None else 1
        for index in range(1, contexts):
            try:
                extra_models.append(
                    load_pywhisper_model(
                        str(path),
                        device=self.device,
                        n_threads=n_threads or None,
                        **self._load_kwargs(),
                    )
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "whisper.cpp extra context %d/%d failed to load (%s); "
                    "continuing with %d context(s)",
                    index + 1,
                    contexts,
                    exc,
                    len(extra_models) + 1,
                )
                break
        if extra_models:
            logger.info(
                "whisper.cpp realtime context pool: %d contexts", len(extra_models) + 1
            )
        return WhisperCppBackend(
            raw,
            device=self.device,
            infer_lock=self.infer_lock,
            extra_models=extra_models,
        )

    def _downgrade_to_cpu(self) -> None:
        self.device = "cpu"
        self.compute_type = "int8"
        if self.model_name in _CPU_HEAVY_ALIASES and not self.allow_cpu_heavy:
            logger.warning(
                "Downgrading '%s' → '%s' for CPU realtime",
                self.model_name,
                CPU_FALLBACK_MODEL,
            )
            self.model_name = CPU_FALLBACK_MODEL
