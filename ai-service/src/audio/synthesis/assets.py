"""Preflight mandatory local Piper fallback voices before serving requests."""

from __future__ import annotations

import logging

from .engines.piper import DEFAULT_VOICE_EN, DEFAULT_VOICE_VI, ensure_model_exists

logger = logging.getLogger(__name__)


def preload_required_piper_voices() -> None:
    """Download both language fallbacks into the persistent voice directory.

    VieNeu supplies its preset voices as part of its own model bundle and is
    warmed with the active administrator-selected preset by ``TTSService``.
    Piper has separate ONNX files, so both VI and EN fallback voices must be
    present before the first interview starts.
    """
    voice_ids = (DEFAULT_VOICE_VI, DEFAULT_VOICE_EN)
    for voice_id in dict.fromkeys(voice_ids):
        logger.info("Preloading mandatory Piper fallback voice: %s", voice_id)
        ensure_model_exists(voice_id)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    preload_required_piper_voices()
    logger.info("All mandatory Piper fallback voices are ready")


if __name__ == "__main__":
    main()
