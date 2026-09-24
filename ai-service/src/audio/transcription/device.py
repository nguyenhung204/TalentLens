"""Device resolution for whisper.cpp (no CTranslate2)."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess

logger = logging.getLogger(__name__)


def cuda_is_available() -> bool:
    """True when an NVIDIA GPU is visible to the process.

    Prefer a lightweight nvidia-smi probe; fall back to CUDA_VISIBLE_DEVICES /
    NVIDIA_VISIBLE_DEVICES hints used by compose GPU overlays.
    """
    visible = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
    if visible == "-1":
        return False
    nvidia_visible = os.environ.get("NVIDIA_VISIBLE_DEVICES", "").strip().lower()
    if nvidia_visible in ("", "void", "none"):
        # Still allow nvidia-smi when compose did not set the env (bare metal).
        pass
    elif nvidia_visible == "-1":
        return False

    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            result = subprocess.run(
                [smi, "-L"],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            if result.returncode == 0 and "GPU " in (result.stdout or ""):
                return True
        except Exception:  # noqa: BLE001
            logger.debug("nvidia-smi probe failed", exc_info=True)

    # Docker's NVIDIA runtime may not include nvidia-smi in the image. The
    # runtime-injected visibility value is the authoritative container probe.
    if nvidia_visible not in ("", "void", "none", "-1"):
        return True
    return False


def is_missing_model_error(exc: BaseException) -> bool:
    """True when GGML weights are missing on disk (not a CUDA/library error)."""
    msg = str(exc).lower()
    # Exclude shared-library load failures — those are CUDA/driver errors,
    # not missing model files.
    if "libcuda" in msg or "libcublas" in msg or "shared object" in msg:
        return False
    needles = (
        "no such file",
        "not found",
        "cannot open",
        "failed to open",
        "unable to open",
        "ggml",
        "model path",
        "does not exist",
    )
    return any(n in msg for n in needles)


# Backward-compatible alias used by older imports/tests.
is_missing_hf_cache_error = is_missing_model_error


def is_cuda_runtime_error(exc: BaseException) -> bool:
    """True when the failure looks like a CUDA/driver/runtime problem."""
    if is_missing_model_error(exc):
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
        "ggml-cuda",
        "failed to initialize cuda",
        "shared object",   # libcuda.so / libcublas.so load failures
        "libcuda",
        "libcublas",
    )
    return any(n in msg for n in needles)


def resolve_device_and_compute_type(
    device: str | None = None,
    compute_type: str | None = None,
) -> tuple[str, str]:
    """Resolve device and a legacy compute_type label (settings arg > auto).

    ``compute_type`` is retained for env/API compatibility but quantization for
    whisper.cpp lives in the GGML filename (e.g. Q5_0), not CT2 compute types.

    Logs the device selection decision for observability.
    """
    original_device = device
    device = device or "auto"
    device = device.strip().lower()
    if device not in ("cuda", "cpu"):
        device = "cuda" if cuda_is_available() else "cpu"

    compute_type = compute_type or ""
    compute_type = compute_type.strip().lower()
    if not compute_type:
        # Legacy labels for compose/tests — real precision is in the GGML filename.
        compute_type = "float16" if device == "cuda" else "int8"

    # Log device selection decision
    if original_device and original_device.strip().lower() in ("cuda", "cpu"):
        # Explicit device requested - log whether it will be used or fallback
        if device == "cuda" and not cuda_is_available():
            logger.warning(
                "Device selection: requested CUDA but GPU not available, falling back to CPU"
            )
        elif device == "cuda":
            logger.info("Device selection: CUDA enabled (GPU available)")
        else:
            logger.info("Device selection: CPU explicitly requested")
    else:
        # Auto-determined device
        if device == "cuda":
            logger.info("Device selection: CUDA auto-detected and enabled")
        else:
            logger.info("Device selection: CPU (no GPU available)")

    return device, compute_type
