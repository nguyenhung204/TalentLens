"""Device / compute-type resolution for faster-whisper."""

from __future__ import annotations

import os


def cuda_is_available() -> bool:
    """True when CTranslate2 sees at least one CUDA device."""
    try:
        import ctranslate2  # type: ignore[import-untyped]

        return ctranslate2.get_cuda_device_count() > 0
    except Exception:
        return False


def is_missing_hf_cache_error(exc: BaseException) -> bool:
    """True when Whisper/HF failed because weights are not on disk."""
    msg = str(exc).lower()
    needles = (
        "cached snapshot",
        "local disk",
        "local_files_only",
        "couldn't find them in the cached",
        "cannot find an appropriate cached",
        "not found in cache",
        "hf_hub_offline",
    )
    return any(n in msg for n in needles)


def is_cuda_runtime_error(exc: BaseException) -> bool:
    """True when the failure looks like a CUDA/driver/runtime problem."""
    if is_missing_hf_cache_error(exc):
        return False
    msg = str(exc).lower()
    needles = (
        "cuda",
        "cublas",
        "cudnn",
        "nvml",
        "no gpu",
        "out of memory",
        "cudnn_status",
    )
    return any(n in msg for n in needles)


def resolve_device_and_compute_type(
    device: str | None = None,
    compute_type: str | None = None,
) -> tuple[str, str]:
    """Resolve device and compute_type (args > env > auto-detect)."""
    device = device or os.environ.get("WHISPER_DEVICE", "auto")
    device = device.strip().lower()
    if device not in ("cuda", "cpu"):
        device = "cuda" if cuda_is_available() else "cpu"

    compute_type = compute_type or os.environ.get("WHISPER_COMPUTE_TYPE", "")
    compute_type = compute_type.strip().lower()
    if not compute_type:
        compute_type = "float16" if device == "cuda" else "int8"

    return device, compute_type
