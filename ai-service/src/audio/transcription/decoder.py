"""Incremental WebM/Ogg → PCM decoder for live MediaRecorder streams."""

from __future__ import annotations

import io
import logging
from typing import Any

logger = logging.getLogger(__name__)


class IncrementalContainerDecoder:
    """Decode a growing WebM/Ogg byte stream to 16 kHz mono PCM.

    Each poll re-demuxes an in-memory snapshot but only decodes packets that
    were not decoded on previous polls (append-only buffer).
    """

    MIN_NEW_BYTES = 4096

    def __init__(self, container_format: str, sample_rate: int) -> None:
        self._container_format = container_format
        self._sample_rate = sample_rate
        self._buffer = bytearray()
        self._bytes_at_last_poll = 0
        self._packets_decoded = 0
        self._produced_bytes = 0
        self._last_diag_seconds = 0.0
        self._logged_open = False

    def feed(self, data: bytes) -> None:
        if data:
            self._buffer.extend(data)

    def poll(self, force: bool = False) -> bytes:
        """Decode packets newer than the last poll; returns fresh PCM bytes."""
        new_bytes = len(self._buffer) - self._bytes_at_last_poll
        if not force and new_bytes < self.MIN_NEW_BYTES:
            return b""
        if not self._buffer:
            return b""
        self._bytes_at_last_poll = len(self._buffer)

        try:
            import av  # type: ignore[import-untyped]
        except ImportError:
            logger.warning(
                "PyAV is not installed; cannot decode %s stream",
                self._container_format,
            )
            return b""

        pcm_parts: list[bytes] = []
        try:
            with av.open(io.BytesIO(bytes(self._buffer)), mode="r") as container:
                audio_stream = next(
                    (s for s in container.streams if s.type == "audio"), None
                )
                if audio_stream is None:
                    return b""
                if not self._logged_open:
                    self._logged_open = True
                    logger.info(
                        "Incremental decoder opened: format=%s, codec=%s",
                        self._container_format,
                        getattr(audio_stream, "name", "unknown"),
                    )
                resampler = av.AudioResampler(
                    format="s16", layout="mono", rate=self._sample_rate
                )
                packet_index = 0
                try:
                    for packet in container.demux(audio_stream):
                        if packet.size == 0:
                            continue
                        packet_index += 1
                        if packet_index <= self._packets_decoded:
                            continue
                        try:
                            frames = packet.decode()
                        except Exception as exc:  # noqa: BLE001
                            logger.debug("Skipping undecodable packet: %s", exc)
                            self._packets_decoded = packet_index
                            continue
                        self._packets_decoded = packet_index
                        for frame in frames:
                            pcm_parts.extend(self._resample(resampler, frame))
                except Exception as exc:  # noqa: BLE001
                    logger.debug("Demux stopped at live edge: %s", exc)
                pcm_parts.extend(self._resample(resampler, None))
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Incremental decode poll failed (format=%s, %d bytes buffered): %s",
                self._container_format,
                len(self._buffer),
                exc,
            )
            return b""

        pcm = b"".join(pcm_parts)
        self._produced_bytes += len(pcm)
        self._log_progress(pcm)
        return pcm

    def close(self) -> None:
        logger.info(
            "Incremental decoder closed: %d container bytes in, %.2fs PCM out",
            len(self._buffer),
            self._produced_bytes / (self._sample_rate * 2),
        )
        self._buffer = bytearray()

    @staticmethod
    def _resample(resampler: Any, frame: Any) -> list[bytes]:
        try:
            resampled = resampler.resample(frame)
        except Exception as exc:  # noqa: BLE001
            logger.debug("Resample error, skipping frame: %s", exc)
            return []
        if resampled is None:
            return []
        frames = resampled if isinstance(resampled, list) else [resampled]
        return [f.to_ndarray().tobytes() for f in frames if f is not None]

    def _log_progress(self, latest_pcm: bytes) -> None:
        seconds = self._produced_bytes / (self._sample_rate * 2)
        if seconds - self._last_diag_seconds < 5.0 or not latest_pcm:
            return
        self._last_diag_seconds = seconds
        try:
            import numpy as np  # type: ignore[import-untyped]

            samples = np.frombuffer(
                latest_pcm[: len(latest_pcm) - (len(latest_pcm) % 2)],
                dtype=np.int16,
            ).astype(np.float64)
            rms = float(np.sqrt(np.mean(samples * samples))) if samples.size else 0.0
        except Exception:  # noqa: BLE001
            rms = -1.0
        logger.info(
            "Incremental decoder progress: %.1fs PCM decoded, recent RMS=%.0f",
            seconds,
            rms,
        )
