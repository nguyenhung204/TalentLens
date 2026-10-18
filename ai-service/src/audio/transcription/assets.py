"""Preflight the GGML files exposed by the STT admin settings catalogue."""

from __future__ import annotations

# Asset acquisition belongs to the transcription domain, not the service root.

import logging
import os
from pathlib import Path

from huggingface_hub import hf_hub_download

logger = logging.getLogger(__name__)

WHISPER_REPOSITORY = "ggerganov/whisper.cpp"
REQUIRED_MODELS: tuple[tuple[str, int], ...] = (
    ("ggml-large-v3-turbo-q5_0.bin", 500_000_000),
)
# Smallest real GGML (tiny) is ~75 MB; anything below this is an error page.
MIN_OFFLINE_MODEL_BYTES = 30_000_000


def offline_assembly_model() -> tuple[str, int] | None:
    """GGML file the assembly-time offline re-STT needs, when it is enabled.

    The image bakes only the live model, so without this the offline safety
    net would fail to load its model and silently keep the live transcript.
    """
    from audio.recording.offline_transcribe import offline_stt_enabled
    from audit.rich_media.offline_backend import assemble_offline_whisper_model

    from .engines.model_loader import resolve_ggml_path

    if not offline_stt_enabled():
        return None
    filename = resolve_ggml_path(assemble_offline_whisper_model()).name
    if any(filename == name for name, _ in REQUIRED_MODELS):
        return None
    return filename, MIN_OFFLINE_MODEL_BYTES


def model_dir() -> Path:
    return Path(os.environ.get("WHISPER_MODEL_DIR", "/opt/app-home/whisper-ggml"))


def ensure_required_models(target_dir: Path | None = None) -> None:
    """Download each selectable model through Hugging Face's LFS/Xet client.

    ``hf_hub_download`` handles the signed redirect used by large Xet files;
    plain curl can receive a small HTML/XML response instead of the model.
    """
    root = target_dir or model_dir()
    root.mkdir(parents=True, exist_ok=True)
    offline = offline_assembly_model()
    models = REQUIRED_MODELS + ((offline,) if offline else ())
    for filename, minimum_bytes in models:
        path = root / filename
        if path.is_file() and path.stat().st_size >= minimum_bytes:
            logger.info("Whisper model ready: %s", filename)
            continue
        if path.exists():
            logger.warning("Removing incomplete Whisper model: %s", filename)
            path.unlink()
        logger.info("Downloading required Whisper model: %s", filename)
        hf_hub_download(
            repo_id=WHISPER_REPOSITORY,
            filename=filename,
            local_dir=str(root),
        )
        if not path.is_file() or path.stat().st_size < minimum_bytes:
            raise RuntimeError(f"Downloaded Whisper model is incomplete: {filename}")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    ensure_required_models()
    logger.info("All required Whisper models are ready")


if __name__ == "__main__":
    main()
