"""Turn an assembled answer temp file into a real PCM16 16 kHz mono WAV.

The browser uplink is either raw PCM16 (declared ``x-audio-format:
pcm_s16le_16k``) or MediaRecorder WebM/Opus (declared ``webm_opus`` or legacy
clients). Wrapping container bytes in a WAV header stored white noise for
every answer, so container input is decoded first; one temp file may hold
several container segments when the recorder restarted mid-answer.
"""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np

from .models import AudioAssemblyState

logger = logging.getLogger(__name__)

SAMPLE_RATE_HZ = 16_000
_EBML_MAGIC = b"\x1a\x45\xdf\xa3"
_OGG_MAGIC = b"OggS"


def container_kind(chunk: bytes) -> str | None:
    """``webm`` / ``ogg`` when ``chunk`` starts with a container header."""
    if chunk[:4] == _EBML_MAGIC:
        return "webm"
    if chunk[:4] == _OGG_MAGIC:
        return "ogg"
    return None


def note_chunk_offset(state: AudioAssemblyState, offset: int, chunk: bytes) -> None:
    """Remember where a container segment starts (called before appending)."""
    if state.input_format == "pcm":
        return
    if container_kind(chunk) is not None:
        state.container_offsets.append(int(offset))


def _pcm_samples(raw: bytes) -> np.ndarray:
    usable = len(raw) - (len(raw) % 2)
    return np.frombuffer(raw[:usable], dtype="<i2").astype(np.int16)


def _segment_bounds(raw: bytes, offsets: list[int]) -> list[tuple[int, int]]:
    starts = sorted({o for o in offsets if 0 <= o < len(raw)})
    if container_kind(raw) is not None and 0 not in starts:
        starts.insert(0, 0)
    bounds: list[tuple[int, int]] = []
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(raw)
        bounds.append((start, end))
    return bounds


def decode_assembled_audio(raw: bytes, state: AudioAssemblyState) -> np.ndarray:
    """Return int16 mono 16 kHz samples for an assembled answer.

    Raises ValueError when container audio cannot be decoded — storing it as
    "PCM" would only publish noise.
    """
    if state.input_format == "pcm":
        return _pcm_samples(raw)
    bounds = _segment_bounds(raw, list(state.container_offsets))
    if not bounds:
        if state.input_format == "webm":
            raise ValueError("declared webm uplink but no container header found")
        # Legacy client, no header anywhere: historical raw-PCM behaviour.
        return _pcm_samples(raw)

    from audio.transcription.decoder import decode_container_to_pcm16

    parts: list[bytes] = []
    for start, end in bounds:
        segment = raw[start:end]
        kind = container_kind(segment) or "webm"
        pcm = decode_container_to_pcm16(segment, kind, SAMPLE_RATE_HZ)
        if not pcm:
            logger.warning(
                "Container segment undecodable session=%s question=%s bytes=%d",
                state.session_id,
                state.question_id,
                len(segment),
            )
        parts.append(pcm)
    pcm_all = b"".join(parts)
    if not pcm_all:
        raise ValueError(
            f"container audio could not be decoded ({len(bounds)} segment(s))"
        )
    if bounds[0][0] > 0:
        logger.info(
            "Dropped %d pre-header bytes session=%s question=%s",
            bounds[0][0],
            state.session_id,
            state.question_id,
        )
    return _pcm_samples(pcm_all)


def write_answer_wav(state: AudioAssemblyState, dest: Path) -> None:
    """Decode the temp file (if needed) and write a 16 kHz mono RIFF WAV."""
    from audio.clip_guard import write_wav16k_mono

    raw = Path(state.temp_file_path).read_bytes()
    write_wav16k_mono(Path(dest), decode_assembled_audio(raw, state))
