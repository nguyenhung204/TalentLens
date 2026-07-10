"""FlowController for backpressure signaling in the AI Service audio stream.

Manages READY/WAIT signal state to regulate the rate of incoming audio data
from the API Gateway. When the internal processing buffer approaches capacity
(80% of max_buffer_bytes), sends a WAIT signal. When the buffer drops below
a recovery threshold (50% of max_buffer_bytes), sends a READY signal.

The FlowController is registered in ServiceRegistry as 'flow_controller'.
"""

from __future__ import annotations

import logging
import time
import threading
from dataclasses import dataclass, field

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

logger = logging.getLogger(__name__)

# Default thresholds
DEFAULT_MAX_BUFFER_BYTES = 10 * 1024 * 1024  # 10MB
DEFAULT_HIGH_WATERMARK = 0.80  # 80% - trigger WAIT
DEFAULT_LOW_WATERMARK = 0.50  # 50% - trigger READY


@dataclass
class FlowControlState:
    """Tracks the current state of backpressure flow control.

    Attributes:
        is_ready: Whether the AI Service is ready to accept more audio data.
        buffer_size_bytes: Current number of bytes buffered for processing.
        max_buffer_bytes: Maximum buffer capacity in bytes (default 10MB).
        last_signal_time: Timestamp of the last flow control signal sent.
    """

    is_ready: bool = True
    buffer_size_bytes: int = 0
    max_buffer_bytes: int = DEFAULT_MAX_BUFFER_BYTES
    last_signal_time: float = 0.0


class FlowController:
    """Manages backpressure READY/WAIT signaling for the AI Service audio stream.

    Monitors the internal processing buffer size and generates FlowControlSignal
    messages to send back through the gRPC stream to the API Gateway.

    The controller uses a hysteresis pattern with two thresholds:
    - High watermark (80%): When buffer exceeds this, send WAIT
    - Low watermark (50%): When buffer drops below this, send READY

    This hysteresis prevents rapid oscillation between READY and WAIT states.

    Thread-safe: all state mutations are protected by a lock.
    """

    def __init__(
        self,
        max_buffer_bytes: int = DEFAULT_MAX_BUFFER_BYTES,
        high_watermark: float = DEFAULT_HIGH_WATERMARK,
        low_watermark: float = DEFAULT_LOW_WATERMARK,
    ) -> None:
        """Initialize the FlowController.

        Args:
            max_buffer_bytes: Maximum buffer capacity in bytes.
            high_watermark: Fraction of max_buffer_bytes at which to send WAIT (0.0-1.0).
            low_watermark: Fraction of max_buffer_bytes at which to send READY (0.0-1.0).

        Raises:
            ValueError: If watermark values are invalid.
        """
        if not (0.0 < low_watermark < high_watermark <= 1.0):
            raise ValueError(
                f"Watermarks must satisfy 0 < low ({low_watermark}) "
                f"< high ({high_watermark}) <= 1.0"
            )
        if max_buffer_bytes <= 0:
            raise ValueError(f"max_buffer_bytes must be positive, got {max_buffer_bytes}")

        self._state = FlowControlState(
            is_ready=True,
            buffer_size_bytes=0,
            max_buffer_bytes=max_buffer_bytes,
            last_signal_time=0.0,
        )
        self._high_watermark = high_watermark
        self._low_watermark = low_watermark
        self._lock = threading.Lock()

        logger.info(
            f"FlowController initialized: max_buffer={max_buffer_bytes} bytes, "
            f"high_watermark={high_watermark:.0%}, low_watermark={low_watermark:.0%}"
        )

    @property
    def state(self) -> FlowControlState:
        """Return a snapshot of the current flow control state (read-only)."""
        with self._lock:
            return FlowControlState(
                is_ready=self._state.is_ready,
                buffer_size_bytes=self._state.buffer_size_bytes,
                max_buffer_bytes=self._state.max_buffer_bytes,
                last_signal_time=self._state.last_signal_time,
            )

    @property
    def is_ready(self) -> bool:
        """Whether the AI Service is currently ready to accept more audio data."""
        with self._lock:
            return self._state.is_ready

    @property
    def buffer_size_bytes(self) -> int:
        """Current buffer size in bytes."""
        with self._lock:
            return self._state.buffer_size_bytes

    @property
    def buffer_utilization(self) -> float:
        """Current buffer utilization as a fraction (0.0-1.0)."""
        with self._lock:
            if self._state.max_buffer_bytes == 0:
                return 0.0
            return self._state.buffer_size_bytes / self._state.max_buffer_bytes

    def add_to_buffer(self, num_bytes: int) -> pb2.FlowControlSignal | None:
        """Record bytes added to the processing buffer.

        Call this when audio data is received and queued for processing.
        Returns a FlowControlSignal if a state transition occurred (READY→WAIT),
        or None if no signal needs to be sent.

        Args:
            num_bytes: Number of bytes added to the buffer.

        Returns:
            A FlowControlSignal(WAIT) if the buffer crossed the high watermark,
            or None if no state change.
        """
        if num_bytes < 0:
            raise ValueError(f"num_bytes must be non-negative, got {num_bytes}")

        with self._lock:
            self._state.buffer_size_bytes += num_bytes
            return self._check_high_watermark()

    def remove_from_buffer(self, num_bytes: int) -> pb2.FlowControlSignal | None:
        """Record bytes consumed/removed from the processing buffer.

        Call this when audio data has been processed and removed from the queue.
        Returns a FlowControlSignal if a state transition occurred (WAIT→READY),
        or None if no signal needs to be sent.

        Args:
            num_bytes: Number of bytes removed from the buffer.

        Returns:
            A FlowControlSignal(READY) if the buffer dropped below the low watermark,
            or None if no state change.
        """
        if num_bytes < 0:
            raise ValueError(f"num_bytes must be non-negative, got {num_bytes}")

        with self._lock:
            self._state.buffer_size_bytes = max(0, self._state.buffer_size_bytes - num_bytes)
            return self._check_low_watermark()

    def set_buffer_size(self, size_bytes: int) -> pb2.FlowControlSignal | None:
        """Directly set the buffer size and check for state transitions.

        Useful when the exact buffer size is known (e.g., from a queue size query).

        Args:
            size_bytes: The current buffer size in bytes.

        Returns:
            A FlowControlSignal if a state transition occurred, or None.
        """
        if size_bytes < 0:
            raise ValueError(f"size_bytes must be non-negative, got {size_bytes}")

        with self._lock:
            self._state.buffer_size_bytes = size_bytes
            # Check both directions
            signal = self._check_high_watermark()
            if signal is None:
                signal = self._check_low_watermark()
            return signal

    def get_signal(self) -> pb2.FlowControlSignal:
        """Get a FlowControlSignal reflecting the current state.

        Always returns a signal (READY or WAIT) based on the current state,
        regardless of whether a transition has occurred.

        Returns:
            A FlowControlSignal with the current signal type.
        """
        with self._lock:
            signal_type = pb2.READY if self._state.is_ready else pb2.WAIT
            return pb2.FlowControlSignal(signal=signal_type)

    def reset(self) -> None:
        """Reset the flow controller to its initial state (READY, empty buffer)."""
        with self._lock:
            self._state.is_ready = True
            self._state.buffer_size_bytes = 0
            self._state.last_signal_time = time.time()
            logger.debug("FlowController reset to initial state")

    def _check_high_watermark(self) -> pb2.FlowControlSignal | None:
        """Check if buffer has crossed the high watermark (must hold lock).

        If currently READY and buffer >= high watermark, transition to WAIT.

        Returns:
            A WAIT signal if transition occurred, None otherwise.
        """
        if not self._state.is_ready:
            return None

        threshold = int(self._state.max_buffer_bytes * self._high_watermark)
        if self._state.buffer_size_bytes >= threshold:
            self._state.is_ready = False
            self._state.last_signal_time = time.time()
            logger.info(
                f"FlowController: WAIT signal sent "
                f"(buffer={self._state.buffer_size_bytes}/{self._state.max_buffer_bytes} bytes, "
                f"{self._state.buffer_size_bytes / self._state.max_buffer_bytes:.0%} utilization)"
            )
            return pb2.FlowControlSignal(signal=pb2.WAIT)

        return None

    def _check_low_watermark(self) -> pb2.FlowControlSignal | None:
        """Check if buffer has dropped below the low watermark (must hold lock).

        If currently in WAIT and buffer < low watermark, transition to READY.

        Returns:
            A READY signal if transition occurred, None otherwise.
        """
        if self._state.is_ready:
            return None

        threshold = int(self._state.max_buffer_bytes * self._low_watermark)
        if self._state.buffer_size_bytes < threshold:
            self._state.is_ready = True
            self._state.last_signal_time = time.time()
            logger.info(
                f"FlowController: READY signal sent "
                f"(buffer={self._state.buffer_size_bytes}/{self._state.max_buffer_bytes} bytes, "
                f"{self._state.buffer_size_bytes / self._state.max_buffer_bytes:.0%} utilization)"
            )
            return pb2.FlowControlSignal(signal=pb2.READY)

        return None

    def make_audio_result(self, signal: pb2.FlowControlSignal) -> pb2.AudioResult:
        """Wrap a FlowControlSignal into an AudioResult for the gRPC stream.

        Convenience method for sending flow control signals through the
        bidirectional StreamAudio RPC.

        Args:
            signal: The FlowControlSignal to wrap.

        Returns:
            An AudioResult containing the flow control signal.
        """
        return pb2.AudioResult(flow_control=signal)
