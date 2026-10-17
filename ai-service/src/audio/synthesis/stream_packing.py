"""Engine-agnostic helpers for true-stream TTS: pack cadence + worker pump.

``StreamPacker`` turns raw float32 synthesis frames into playable mini-WAVs
cut at zero-crossings, with one utterance gain (ramp-down only) and a ramped
cadence. ``pump_in_worker`` runs a blocking producer on a worker thread so
inference never waits on the network consumer.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from typing import Callable, Generator, Iterable

import numpy as np

from .audio_processing import (
    UtteranceGain,
    find_zero_crossing_cut,
    float32_to_wav_pcm16,
)

logger = logging.getLogger(__name__)


class StreamPacker:
    """Accumulate frames and emit WAV packs on the stream cadence.

    Cadence: pack 1 = ``first_samples``; later packs are capped at the audio
    already emitted, growing to ``chunk_samples``. Pack n reaches the client at
    C_n*RTF while playback of earlier packs ends at C_1*RTF + C_{n-1}, so
    s_2 <= C_1 keeps the first seam safe for any RTF < 1 (a 1.5 s pack 2 after
    a 0.8 s pack 1 underran above RTF 0.533).
    """

    def __init__(
        self,
        sample_rate: int,
        *,
        first_samples: int,
        chunk_samples: int,
        window: int,
        target_peak: float,
    ) -> None:
        self._sample_rate = int(sample_rate)
        self._first = max(1, int(first_samples))
        self._chunk = max(self._first, int(chunk_samples))
        self._window = max(1, int(window))
        self._gain = UtteranceGain(target_peak)
        self._pending = np.zeros(0, dtype=np.float32)
        self.emitted_samples = 0
        self.wav_count = 0

    @classmethod
    def from_seconds(
        cls,
        sample_rate: int,
        *,
        first_seconds: float,
        chunk_seconds: float,
        window_seconds: float,
        target_peak: float,
    ) -> "StreamPacker":
        return cls(
            sample_rate,
            first_samples=int(first_seconds * sample_rate),
            chunk_samples=int(chunk_seconds * sample_rate),
            window=int(window_seconds * sample_rate),
            target_peak=target_peak,
        )

    def _need(self) -> int:
        if self.wav_count == 0:
            return self._first
        return min(self._chunk, max(self._first, self.emitted_samples))

    def _encode(self, chunk: np.ndarray, *, fade_lead: bool, fade_trail: bool) -> bytes:
        self.emitted_samples += int(chunk.size)
        wav = float32_to_wav_pcm16(
            self._gain.apply(chunk, self._sample_rate),
            self._sample_rate,
            fade_lead=fade_lead,
            fade_trail=fade_trail,
            gain=1.0,
        )
        if wav:
            self.wav_count += 1
        return wav

    def feed(self, frame: np.ndarray) -> Generator[bytes, None, None]:
        """Add one synthesis frame; yield every pack that became complete."""
        arr = np.asarray(frame, dtype=np.float32).reshape(-1)
        if arr.size == 0:
            return
        self._pending = (
            np.concatenate([self._pending, arr]) if self._pending.size else arr
        )
        while self._pending.size >= self._need():
            need = self._need()
            cut = find_zero_crossing_cut(self._pending, need, self._window)
            cut = max(1, min(cut, int(self._pending.size)))
            chunk = self._pending[:cut]
            self._pending = self._pending[cut:]
            # Internal seams are zero-crossing cuts: fade only the utterance lead.
            wav = self._encode(chunk, fade_lead=self.wav_count == 0, fade_trail=False)
            if not wav:
                break
            yield wav

    def finish(self) -> bytes | None:
        """Flush the tail (faded out) once the engine stops producing frames."""
        if self._pending.size == 0:
            return None
        tail = self._pending
        self._pending = np.zeros(0, dtype=np.float32)
        return self._encode(tail, fade_lead=self.wav_count == 0, fade_trail=True) or None


def pump_in_worker(
    produce: Callable[[threading.Event], Iterable[bytes]],
    *,
    max_packs: int,
    join_timeout_seconds: float,
    drain_poll_seconds: float,
    thread_name: str,
) -> Generator[bytes, None, None]:
    """Run ``produce(stop)`` on a worker thread; yield packs as they arrive.

    The consumer (gRPC writer) must never be on the critical path of
    inference: yielding straight from the inference loop let every socket
    write pause synthesis and pushed the effective RTF above 1.0.
    """
    packs: queue.Queue[bytes | None] = queue.Queue(maxsize=max_packs)
    failure: list[BaseException] = []
    stop = threading.Event()

    def run() -> None:
        produced = iter(produce(stop))
        try:
            for pack in produced:
                if stop.is_set():
                    return
                packs.put(pack)
        except BaseException as exc:  # noqa: BLE001
            failure.append(exc)
        finally:
            # Close explicitly so a producer holding a lock releases it now.
            close = getattr(produced, "close", None)
            if close is not None:
                close()
            packs.put(None)

    worker = threading.Thread(target=run, name=thread_name, daemon=True)
    worker.start()
    try:
        while True:
            pack = packs.get()
            if pack is None:
                break
            yield pack
    finally:
        # Consumer gone (barge-in / cancelled RPC). The worker may be parked on
        # a full queue *while holding an inference lock*, so draining is what
        # lets it observe `stop` — otherwise later utterances deadlock.
        stop.set()
        deadline = time.monotonic() + join_timeout_seconds
        while worker.is_alive() and time.monotonic() < deadline:
            try:
                packs.get(timeout=drain_poll_seconds)
            except queue.Empty:
                continue
        if worker.is_alive():
            logger.warning(
                "[TTS] synthesis worker %s still running after %.1fs",
                thread_name,
                join_timeout_seconds,
            )
    if failure:
        raise failure[0]
