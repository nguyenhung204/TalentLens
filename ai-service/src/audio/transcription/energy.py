"""PCM energy analysis for speech presence and silence trimming."""

from __future__ import annotations

from .config import StreamConfig


class SpeechEnergyAnalyzer:
    """RMS / speech-block helpers used to gate Whisper invocation."""

    def __init__(self, config: StreamConfig) -> None:
        self._config = config

    @property
    def sample_rate(self) -> int:
        return self._config.sample_rate

    @property
    def bytes_per_sample(self) -> int:
        return self._config.bytes_per_sample

    def rms(self, pcm: bytes) -> float:
        """Root-mean-square level of int16 PCM (0 for empty input)."""
        import numpy as np  # type: ignore[import-untyped]

        usable = len(pcm) - (len(pcm) % self.bytes_per_sample)
        if usable <= 0:
            return 0.0
        samples = np.frombuffer(pcm[:usable], dtype=np.int16).astype(np.float64)
        return float(np.sqrt(np.mean(samples * samples))) if samples.size else 0.0

    def speech_block_count(self, pcm: bytes, *, floor: float | None = None) -> int:
        """Count 100 ms blocks whose RMS is above the speech energy floor."""
        threshold = self._config.speech_rms if floor is None else floor
        block = int(0.1 * self.sample_rate) * self.bytes_per_sample
        if block <= 0:
            return 0
        speech_blocks = 0
        for offset in range(0, len(pcm), block):
            if self.rms(pcm[offset : offset + block]) >= threshold:
                speech_blocks += 1
        return speech_blocks

    def buffer_has_speech(self, pcm: bytes) -> bool:
        """True when the buffer contains enough supra-threshold speech energy."""
        return (
            self.speech_block_count(pcm) * 0.1 >= self._config.min_speech_seconds
        )

    def has_recent_speech(self, pcm: bytes) -> bool:
        """True when the last ~1.5s still contains speech."""
        recent = pcm[-int(1.5 * self._config.bytes_per_second) :]
        return self.speech_block_count(recent) * 0.1 >= min(
            self._config.min_speech_seconds, 0.5
        )

    def has_speech(self, pcm: bytes) -> bool:
        """True when enough speech exists overall and recently."""
        return self.buffer_has_speech(pcm) and self.has_recent_speech(pcm)

    def trim_silence(self, pcm: bytes) -> bytes:
        """Drop leading/trailing room-tone so Whisper is not fed empty pads."""
        block = int(0.1 * self.sample_rate) * self.bytes_per_sample
        if block <= 0 or len(pcm) < block:
            return pcm
        offsets = range(0, len(pcm) - (len(pcm) % block), block)
        speech_idx = [
            i
            for i, offset in enumerate(offsets)
            if self.rms(pcm[offset : offset + block]) >= self._config.speech_rms
        ]
        if not speech_idx:
            return b""
        pad = 2  # 200 ms around the speech region
        start = max(0, speech_idx[0] - pad) * block
        end = min(len(pcm), (speech_idx[-1] + 1 + pad) * block)
        return pcm[start:end]
