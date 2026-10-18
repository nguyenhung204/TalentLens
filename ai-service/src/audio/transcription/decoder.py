"""Incremental WebM/Ogg → PCM decoder for live MediaRecorder streams."""

from __future__ import annotations

import io
import logging
from typing import Any

logger = logging.getLogger(__name__)

# Matroska/WebM top-level Cluster element id. MediaRecorder writes a Segment
# of unknown size, so "header bytes + any later Cluster..." is itself a valid
# WebM stream: that is what lets a poll re-demux only the live tail.
_WEBM_CLUSTER_ID = b"\x1f\x43\xb6\x75"


class IncrementalContainerDecoder:
    """Decode a growing WebM/Ogg byte stream to 16 kHz mono PCM.

    Each poll demuxes ``header + bytes from the last cluster boundary`` (WebM)
    instead of the whole buffer, so total work stays linear in the stream
    length (the old full re-demux per poll was quadratic). Packets already
    decoded are skipped by presentation timestamp, and one codec context +
    resampler live for the whole stream so Opus state and pre-skip are not
    reset on every poll.
    """

    MIN_NEW_BYTES = 4096

    def __init__(self, container_format: str, sample_rate: int) -> None:
        self._container_format = container_format
        self._sample_rate = sample_rate
        self._buffer = bytearray()
        self._bytes_at_last_poll = 0
        # WebM: end of the EBML/Segment/Tracks header (first Cluster offset).
        self._header_end: int | None = None
        # Buffer offset the next poll starts demuxing from (a Cluster start).
        self._tail_start = 0
        self._last_pts: int | None = None
        # Buffer offset of the newest decoded packet (bounds the tail move).
        self._last_decoded_offset = -1
        self._packets_decoded = 0
        self._codec: Any | None = None
        self._resampler: Any | None = None
        self._produced_bytes = 0
        self._demuxed_bytes = 0
        self._last_diag_seconds = 0.0
        self._logged_open = False

    @property
    def demuxed_bytes(self) -> int:
        """Total bytes handed to the demuxer so far (linear-cost diagnostics)."""
        return self._demuxed_bytes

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

        self._locate_header()
        tail_mode = self._tail_mode()
        snapshot = self._snapshot(tail_mode)
        pcm_parts: list[bytes] = []
        try:
            decoded_any = self._demux_decode(av, snapshot, pcm_parts, tail_mode)
            if tail_mode and not decoded_any and force:
                # A false Cluster match inside payload bytes: one full re-demux.
                self._demux_decode(av, bytes(self._buffer), pcm_parts, False)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Incremental decode poll failed (format=%s, %d bytes buffered): %s",
                self._container_format,
                len(self._buffer),
                exc,
            )
            return b""
        self._advance_tail()
        if force:
            pcm_parts.extend(self._flush_resampler(av))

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
        self._codec = None
        self._resampler = None

    # ── internals ────────────────────────────────────────────────────────

    def _locate_header(self) -> None:
        if self._container_format != "webm" or self._header_end is not None:
            return
        index = self._buffer.find(_WEBM_CLUSTER_ID)
        if index > 0:
            self._header_end = index
            self._tail_start = index

    def _tail_mode(self) -> bool:
        return (
            self._header_end is not None
            and self._tail_start > self._header_end
            and self._last_pts is not None
        )

    def _snapshot(self, tail_mode: bool) -> bytes:
        if not tail_mode:
            return bytes(self._buffer)
        assert self._header_end is not None
        return bytes(self._buffer[: self._header_end]) + bytes(
            self._buffer[self._tail_start :]
        )

    def _advance_tail(self) -> None:
        """Move the demux start to the last Cluster that began before the
        newest decoded packet.

        That cluster's first packet is then always an already-decoded one, so
        the demuxer's start-of-stream side data (Opus pre-skip) never lands
        on a fresh packet and drops audio. Its decoded packets are skipped by
        pts on the next poll.
        """
        if self._header_end is None or self._last_decoded_offset <= self._tail_start:
            return
        last = self._buffer.rfind(
            _WEBM_CLUSTER_ID, self._tail_start, self._last_decoded_offset
        )
        if last > self._tail_start:
            self._tail_start = last

    def _demux_decode(
        self, av: Any, snapshot: bytes, pcm_parts: list[bytes], tail_mode: bool
    ) -> bool:
        self._demuxed_bytes += len(snapshot)
        decoded_any = False
        with av.open(io.BytesIO(snapshot), mode="r") as container:
            audio_stream = next(
                (s for s in container.streams if s.type == "audio"), None
            )
            if audio_stream is None:
                return False
            codec = self._ensure_codec(av, audio_stream)
            packet_index = 0
            try:
                for packet in container.demux(audio_stream):
                    if packet.size == 0:
                        continue
                    packet_index += 1
                    if self._already_decoded(packet, packet_index, tail_mode):
                        continue
                    decoded_any = True
                    try:
                        frames = codec.decode(packet)
                    except Exception as exc:  # noqa: BLE001
                        logger.debug("Skipping undecodable packet: %s", exc)
                        frames = []
                    self._mark_decoded(packet, packet_index, tail_mode)
                    for frame in frames:
                        pcm_parts.extend(self._resample(frame))
            except Exception as exc:  # noqa: BLE001
                logger.debug("Demux stopped at live edge: %s", exc)
        return decoded_any

    def _ensure_codec(self, av: Any, audio_stream: Any) -> Any:
        if self._codec is not None:
            return self._codec
        template = audio_stream.codec_context
        codec = av.CodecContext.create(template.name, "r")
        extradata = getattr(template, "extradata", None)
        if extradata:
            codec.extradata = extradata
        for attr in ("sample_rate", "layout"):
            try:
                value = getattr(template, attr, None)
                if value:
                    setattr(codec, attr, value)
            except Exception:  # noqa: BLE001 — read-only on some PyAV builds
                pass
        self._codec = codec
        self._resampler = av.AudioResampler(
            format="s16", layout="mono", rate=self._sample_rate
        )
        if not self._logged_open:
            self._logged_open = True
            logger.info(
                "Incremental decoder opened: format=%s, codec=%s",
                self._container_format,
                getattr(template, "name", "unknown"),
            )
        return codec

    def _already_decoded(self, packet: Any, index: int, tail_mode: bool) -> bool:
        pts = packet.pts if packet.pts is not None else packet.dts
        if pts is not None and self._last_pts is not None:
            return pts <= self._last_pts
        if pts is None and not tail_mode:
            # No timestamps (rare): fall back to counting from the stream start.
            return index <= self._packets_decoded
        return False

    def _mark_decoded(self, packet: Any, index: int, tail_mode: bool) -> None:
        pts = packet.pts if packet.pts is not None else packet.dts
        if pts is not None:
            self._last_pts = pts if self._last_pts is None else max(self._last_pts, pts)
        offset = self._buffer_offset(getattr(packet, "pos", None), tail_mode)
        if offset is not None:
            self._last_decoded_offset = max(self._last_decoded_offset, offset)
        if not tail_mode:
            self._packets_decoded = max(self._packets_decoded, index)

    def _buffer_offset(self, pos: Any, tail_mode: bool) -> int | None:
        """Map a demuxer byte position in the snapshot back to the buffer."""
        if not isinstance(pos, int) or pos < 0:
            return None
        if not tail_mode:
            return pos
        assert self._header_end is not None
        if pos < self._header_end:
            return None
        return self._tail_start + (pos - self._header_end)

    def _flush_resampler(self, av: Any) -> list[bytes]:
        """Drain the resampler tail (forced polls), then start a fresh one."""
        if self._resampler is None:
            return []
        tail = self._resample(None)
        self._resampler = av.AudioResampler(
            format="s16", layout="mono", rate=self._sample_rate
        )
        return tail

    def _resample(self, frame: Any) -> list[bytes]:
        if self._resampler is None:
            return []
        try:
            resampled = self._resampler.resample(frame)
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


def decode_container_to_pcm16(
    data: bytes, container_format: str, sample_rate: int = 16_000
) -> bytes:
    """Decode a complete WebM/Ogg byte string to PCM16 mono at ``sample_rate``."""
    decoder = IncrementalContainerDecoder(container_format, sample_rate)
    decoder.feed(data)
    try:
        return decoder.poll(force=True)
    finally:
        decoder.close()
