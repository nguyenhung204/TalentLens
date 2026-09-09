"""Stub transcription engine for development and tests."""

from __future__ import annotations

from ..types import TranscriptionEngine, TranscriptionSegment


class StubTranscriptionEngine(TranscriptionEngine):
    """Accumulates chunks and returns placeholder transcription text."""

    def __init__(self, partial_interval: int = 5) -> None:
        self._partial_interval = partial_interval
        self._chunk_count = 0
        self._total_bytes = 0
        self._accumulated_bytes = 0

    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        self._chunk_count += 1
        self._total_bytes += len(audio_data)
        self._accumulated_bytes += len(audio_data)

        segments: list[TranscriptionSegment] = []
        if self._chunk_count % self._partial_interval == 0:
            segments.append(
                TranscriptionSegment(
                    text=(
                        f"[partial transcription: {self._chunk_count} chunks, "
                        f"{self._total_bytes} bytes received]"
                    ),
                    is_final=False,
                )
            )
        return segments

    def finalize(self) -> list[TranscriptionSegment]:
        if self._total_bytes == 0:
            return []
        final_text = (
            f"[Transcription complete: processed {self._chunk_count} chunks, "
            f"{self._total_bytes} bytes total]"
        )
        return [TranscriptionSegment(text=final_text, is_final=True)]

    def reset(self) -> None:
        self._chunk_count = 0
        self._total_bytes = 0
        self._accumulated_bytes = 0
