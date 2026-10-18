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
# One offline model at a time: when the admin switches ``stt.model`` the old
# backend is dropped so its GPU memory is released.
_cached_backends: dict[str, Any] = {}

# Dedicated inference lock for the offline pass. Kept SEPARATE from the
# realtime whisper.cpp _INFER_LOCK so a long offline re-transcription can never
# serialize behind / in front of the live partials of the next question.
_OFFLINE_INFER_LOCK = threading.Lock()

_DEFAULT_STT_MODEL = "large-v3-turbo-q5_0"


def offline_whisper_device() -> str:
    """``RICH_MEDIA_WHISPER_DEVICE`` (default ``auto``: GPU when visible, else CPU)."""
    return os.environ.get("RICH_MEDIA_WHISPER_DEVICE", "").strip().lower() or "auto"


def offline_whisper_model() -> str:
    """Model for every offline pass (assembly re-STT, chapters, write-back).

    The Admin setting ``stt.model`` is the single source of truth, so offline
    transcripts use the same model the operator chose for live STT.
    ``RICH_MEDIA_WHISPER_MODEL`` is an explicit operator override only.
    """
    override = os.environ.get("RICH_MEDIA_WHISPER_MODEL", "").strip()
    if override:
        return override
    from infrastructure.settings import cfg

    return cfg.get("stt.model", _DEFAULT_STT_MODEL).strip() or _DEFAULT_STT_MODEL


def get_offline_whisper_backend(model_name: str | None = None) -> Any | None:
    """Process-wide cached WhisperCppBackend for offline STT.

    Device from :func:`offline_whisper_device`, model from
    :func:`offline_whisper_model`; weights resolve from the shared GGML mount
    (``WHISPER_MODEL_DIR``) or the image bake.
    """
    model_name = (model_name or "").strip() or offline_whisper_model()

    with _model_lock:
        cached = _cached_backends.get(model_name)
        if cached is not None:
            return cached
        _cached_backends.clear()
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
            "Offline STT: model=%s device=%s compute_type=%s",
            model_name,
            device,
            compute_type,
        )
        # Dedicated lock: never contend with the realtime stream engines on the
        # shared module-wide _INFER_LOCK.
        loader = WhisperModelLoader(
            model_name,
            device,
            compute_type,
            infer_lock=_OFFLINE_INFER_LOCK,
            allow_cpu_heavy=True,
            model_dir=model_dir,
            # Never touch CUDA_VISIBLE_DEVICES: a CPU fallback must not hide
            # the GPU from other models in the same process.
            hide_cuda_on_cpu=False,
        )
        loader.load()
        if loader.model is None:
            path = resolve_ggml_path(model_name, model_dir)
            logger.error(
                "Offline whisper model failed to load "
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
