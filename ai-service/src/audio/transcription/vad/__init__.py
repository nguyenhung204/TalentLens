"""Voice-activity detection adapters used by streaming transcription."""

from .silero import SileroVadOnnx, vad_from_config

__all__ = ["SileroVadOnnx", "vad_from_config"]
