"""Audio container format detection (MediaRecorder WebM/Ogg vs raw PCM)."""

from __future__ import annotations

# Magic bytes of container formats browsers produce via MediaRecorder.
_EBML_MAGIC = b"\x1a\x45\xdf\xa3"  # WebM/Matroska
_OGG_MAGIC = b"OggS"


def detect_audio_format(data: bytes) -> str:
    """Classify a chunk by leading magic bytes: webm | ogg | unknown | pcm.

    Mid-stream MediaRecorder fragments do NOT start with EBML/Ogg magic. Those
    must NOT be labeled ``pcm`` or the engine will feed compressed bytes into
    Whisper as int16 samples and produce only hallucinations.
    """
    if not data:
        return "unknown"
    if data[: len(_EBML_MAGIC)] == _EBML_MAGIC:
        return "webm"
    if data[: len(_OGG_MAGIC)] == _OGG_MAGIC:
        return "ogg"
    # Heuristic: real int16 PCM interview audio rarely starts with printable
    # ASCII; WebM cluster fragments often look "binary random". Prefer unknown
    # so the stream engine waits for a container header unless PCM is explicit.
    return "unknown"
