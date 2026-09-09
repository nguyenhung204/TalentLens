"""Audio domain: assembly, transcription, and speech synthesis.

Exports are loaded lazily so an asset-preflight command does not initialize
unrelated audio engines or infrastructure clients.
"""

from typing import Any

__all__ = ["AudioAssemblerService", "TranscriptionService", "TTSService"]


def __getattr__(name: str) -> Any:
    if name == "AudioAssemblerService":
        from .recording import AudioAssemblerService

        return AudioAssemblerService
    if name == "TranscriptionService":
        from .transcription import TranscriptionService

        return TranscriptionService
    if name == "TTSService":
        from .synthesis import TTSService

        return TTSService
    raise AttributeError(name)
