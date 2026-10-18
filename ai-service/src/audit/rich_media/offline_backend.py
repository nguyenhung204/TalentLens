"""Process-wide offline whisper.cpp backend for chapters / answer re-STT.

Split from :mod:`audit.rich_media.chapters` (model loading vs. chapter logic).
"""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_model_lock = threading.Lock()
# Keyed by model name: the assembly-time pass (ASSEMBLE_OFFLINE_WHISPER_MODEL)
# and the rich-media pass share one cached backend when they use one model.
_cached_backends: dict[str, Any] = {}

# Dedicated inference lock for the offline CPU pass. Kept SEPARATE from the
# realtime whisper.cpp _INFER_LOCK so a long offline re-transcription (tens of
# seconds on CPU for a full answer WAV) can never serialize behind / in front of
# the live GPU partials of the next question. Without this, finalize-time
# offline STT blocked realtime partials for ~30s (observed lock wait 29s).
_OFFLINE_INFER_LOCK = threading.Lock()


def offline_whisper_device() -> str:
    """``RICH_MEDIA_WHISPER_DEVICE`` (default ``cpu``).

    Offline STT is background work; defaulting to ``auto`` put a second whisper
    model on the GPU inside ai-service and competed with live STT for VRAM.
    ``cuda``/``auto`` remain available when set explicitly.
    """
    return os.environ.get("RICH_MEDIA_WHISPER_DEVICE", "").strip().lower() or "cpu"


def rich_media_whisper_model() -> str:
    return (
        os.environ.get("RICH_MEDIA_WHISPER_MODEL", "").strip()
        or os.environ.get("WHISPER_MODEL", "base").strip()
        or "base"
    )


def assemble_offline_whisper_model() -> str:
    """``ASSEMBLE_OFFLINE_WHISPER_MODEL``; defaults to the rich-media model
    so both passes share one loaded backend (and one model cache)."""
    return (
        os.environ.get("ASSEMBLE_OFFLINE_WHISPER_MODEL", "").strip()
        or rich_media_whisper_model()
    )


def get_offline_whisper_backend(model_name: str | None = None) -> Any | None:
    """Process-wide cached WhisperCppBackend for offline chapter STT.

    CPU unless ``RICH_MEDIA_WHISPER_DEVICE`` says otherwise. Prefers
    ``RICH_MEDIA_WHISPER_MODEL`` (default base)
    and resolves weights from ``BAKED_WHISPER_HOME`` when the mount is incomplete.
    Never uses CUDA / fp16 — rich-media-worker images are CPU-only.
    """
    model_name = (model_name or "").strip() or rich_media_whisper_model()
    # Offline chapters must stay on a small CPU model even if live STT uses turbo.
    # This is post-interview work, so accuracy matters more than realtime
    # latency. Do not silently downgrade a configured offline model to `base`:
    # Vietnamese names and organisations are where small is materially better.

    with _model_lock:
        cached = _cached_backends.get(model_name)
        if cached is not None:
            return cached
        from audio.transcription.engines.model_loader import (
            WhisperModelLoader,
            resolve_ggml_path,
        )

        # Passed to the loader explicitly: writing WHISPER_MODEL_DIR into
        # os.environ would also redirect live STT and Silero in this process.
        model_dir = _resolve_offline_model_dir(model_name)

        from audio.transcription.device import resolve_device_and_compute_type

        device, compute_type = resolve_device_and_compute_type(offline_whisper_device())

        logger.info(
            "Offline STT device selection (rich media chapters): device=%s, compute_type=%s",
            device,
            compute_type,
        )
        # Pass a dedicated lock so this CPU backend never contends with the
        # realtime GPU stream engines on the shared module-wide _INFER_LOCK.
        loader = WhisperModelLoader(
            model_name,
            device,
            compute_type,
            infer_lock=_OFFLINE_INFER_LOCK,
            allow_cpu_heavy=True,
            model_dir=model_dir,
            # Never touch CUDA_VISIBLE_DEVICES: in ai-service this CPU model
            # lives next to the live CUDA whisper + TTS.
            hide_cuda_on_cpu=False,
        )
        loader.load()
        if loader.model is None:
            path = resolve_ggml_path(model_name, model_dir)
            logger.error(
                "Whisper model failed to load for offline chapters "
                "(model=%s path=%s exists=%s)",
                model_name,
                path,
                path.is_file(),
            )
            return None
        _cached_backends[model_name] = loader.model
        return loader.model


def _resolve_offline_model_dir(model_name: str) -> Path | None:
    """Prefer mount, then image-baked GGML, so chapters never depend on HF download."""
    from audio.transcription.engines.model_loader import resolve_ggml_path

    candidates: list[Path] = []
    for key in ("WHISPER_MODEL_DIR", "BAKED_WHISPER_HOME"):
        raw = os.environ.get(key, "").strip()
        if raw:
            candidates.append(Path(raw))
    candidates.append(Path("/opt/baked-whisper-ggml"))
    candidates.append(Path("/opt/app-home/whisper-ggml"))

    seen: set[str] = set()
    for root in candidates:
        key = str(root.resolve()) if root.exists() else str(root)
        if key in seen:
            continue
        seen.add(key)
        path = resolve_ggml_path(model_name, root)
        if path.is_file():
            return root
    return None

def reset_offline_whisper_cache() -> None:
    """Test helper — clear cached backends."""
    with _model_lock:
        _cached_backends.clear()
