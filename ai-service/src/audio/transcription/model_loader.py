"""Lazy faster-whisper model loading (HF cache / CUDA fallback)."""

from __future__ import annotations

import logging
import os
from typing import Any

from .config import CPU_FALLBACK_MODEL, CPU_HEAVY_MODELS
from .device import is_cuda_runtime_error, is_missing_hf_cache_error

logger = logging.getLogger(__name__)


class WhisperModelLoader:
    """Owns model identity + device; constructs WhisperModel on demand."""

    def __init__(
        self,
        model_name: str,
        device: str,
        compute_type: str,
    ) -> None:
        if model_name.endswith(".en"):
            model_name = model_name[: -len(".en")]
        if device == "cpu" and model_name in CPU_HEAVY_MODELS:
            logger.warning(
                "WHISPER_MODEL=%s is too slow for realtime on CPU; "
                "downgrading to '%s'. Use docker-compose.gpu.yml for medium.",
                model_name,
                CPU_FALLBACK_MODEL,
            )
            model_name = CPU_FALLBACK_MODEL
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type
        self.model: Any | None = None
        self.loaded = False

    def load(self) -> None:
        """Load faster-whisper, degrading safely when unavailable."""
        try:
            from faster_whisper import WhisperModel  # type: ignore[import-untyped]
        except ImportError:
            logger.warning(
                "faster-whisper is not installed; transcription will return empty results"
            )
            return

        if self.device == "cuda":
            try:
                import ctranslate2  # type: ignore[import-untyped]

                if int(ctranslate2.get_cuda_device_count() or 0) < 1:
                    raise RuntimeError("No CUDA devices visible to ctranslate2")
            except Exception as cuda_probe_exc:
                logger.warning(
                    "CUDA probe failed (%s); falling back to CPU before model download",
                    cuda_probe_exc,
                )
                self._downgrade_to_cpu()

        try:
            self.model = self.instantiate(self.model_name)
            self.loaded = True
            logger.info(
                "faster-whisper model '%s' loaded (device=%s, compute_type=%s)",
                self.model_name,
                self.device,
                self.compute_type,
            )
        except Exception as exc:
            logger.warning(
                "Failed to load faster-whisper model '%s' on %s/%s: %s",
                self.model_name,
                self.device,
                self.compute_type,
                exc,
            )
            if is_missing_hf_cache_error(exc):
                logger.error(
                    "Whisper weights missing under HF_HOME=%s. "
                    "Ensure ./data/huggingface is writable, set HF_HUB_OFFLINE=0 for "
                    "one pull, then set HF_HUB_OFFLINE=1 after hub/ is populated.",
                    os.environ.get("HF_HOME", ""),
                )
                return
            if self.device != "cuda" or not is_cuda_runtime_error(exc):
                return
            try:
                self._downgrade_to_cpu()
                self.model = self.instantiate(self.model_name)
                self.loaded = True
                logger.info(
                    "faster-whisper model '%s' loaded on CPU fallback (compute_type=%s)",
                    self.model_name,
                    self.compute_type,
                )
            except Exception as cpu_exc:
                logger.warning(
                    "CPU fallback also failed for model '%s': %s",
                    self.model_name,
                    cpu_exc,
                )

    def instantiate(self, model_name: str) -> Any:
        """Construct WhisperModel, preferring the on-disk HF cache."""
        from faster_whisper import WhisperModel  # type: ignore[import-untyped]

        kwargs: dict[str, Any] = {
            "device": self.device,
            "compute_type": self.compute_type,
        }
        download_root = os.environ.get("WHISPER_DOWNLOAD_ROOT", "").strip()
        if download_root:
            kwargs["download_root"] = download_root

        prefer_local = os.environ.get("HF_HUB_OFFLINE", "").strip().lower() in (
            "1",
            "true",
            "yes",
        ) or os.environ.get("WHISPER_LOCAL_FILES_ONLY", "").strip().lower() in (
            "1",
            "true",
            "yes",
        )
        try:
            if prefer_local:
                logger.info(
                    "Loading Whisper '%s' from local HF cache (offline preferred)",
                    model_name,
                )
                return WhisperModel(model_name, local_files_only=True, **kwargs)
            # Online path: try local first for speed, then allow one hub pull.
            try:
                return WhisperModel(model_name, local_files_only=True, **kwargs)
            except Exception as local_exc:
                logger.warning(
                    "Whisper '%s' not in local HF cache (%s); downloading once into %s "
                    "(set HF_HUB_OFFLINE=1 after hub/ is populated)",
                    model_name,
                    local_exc,
                    os.environ.get("HF_HOME")
                    or os.environ.get("WHISPER_DOWNLOAD_ROOT")
                    or "~/.cache/huggingface",
                )
                prev_offline = os.environ.pop("HF_HUB_OFFLINE", None)
                try:
                    return WhisperModel(model_name, local_files_only=False, **kwargs)
                finally:
                    if prev_offline is not None:
                        os.environ["HF_HUB_OFFLINE"] = prev_offline
        except Exception as local_exc:
            if prefer_local:
                # Fail fast — avoid download-retry spam while offline / cache empty.
                raise RuntimeError(
                    f"Whisper '{model_name}' missing under HF_HOME="
                    f"{os.environ.get('HF_HOME', '')}. "
                    "Set HF_HUB_OFFLINE=0 (and WHISPER_MODEL=base on CPU) for one "
                    "pull into ./data/huggingface, then set HF_HUB_OFFLINE=1."
                ) from local_exc
            raise

    def _downgrade_to_cpu(self) -> None:
        self.device, self.compute_type = "cpu", "int8"
        if self.model_name in CPU_HEAVY_MODELS:
            logger.warning(
                "Downgrading '%s' → '%s' for CPU realtime",
                self.model_name,
                CPU_FALLBACK_MODEL,
            )
            self.model_name = CPU_FALLBACK_MODEL
