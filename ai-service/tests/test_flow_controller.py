"""Unit tests for FlowController backpressure signaling.

Tests the READY/WAIT state machine, buffer monitoring, threshold transitions,
and edge cases for the flow control mechanism.
"""

from __future__ import annotations

import sys
import os
import time
import threading

import pytest

# Add source and generated paths
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

import ai_service_pb2 as pb2
from interview.flow_controller import FlowController, FlowControlState, DEFAULT_MAX_BUFFER_BYTES


class TestFlowControllerInitialization:
    """Tests for FlowController construction and configuration."""

    def test_default_initialization(self):
        """FlowController starts in READY state with empty buffer."""
        fc = FlowController()
        assert fc.is_ready is True
        assert fc.buffer_size_bytes == 0
        assert fc.buffer_utilization == 0.0

    def test_custom_configuration(self):
        """FlowController accepts custom buffer size and watermarks."""
        fc = FlowController(
            max_buffer_bytes=5 * 1024 * 1024,
            high_watermark=0.90,
            low_watermark=0.40,
        )
        state = fc.state
        assert state.max_buffer_bytes == 5 * 1024 * 1024
        assert state.is_ready is True

    def test_invalid_watermark_order_raises(self):
        """Raises ValueError if low watermark >= high watermark."""
        with pytest.raises(ValueError, match="Watermarks must satisfy"):
            FlowController(high_watermark=0.5, low_watermark=0.8)

    def test_equal_watermarks_raises(self):
        """Raises ValueError if low watermark == high watermark."""
        with pytest.raises(ValueError, match="Watermarks must satisfy"):
            FlowController(high_watermark=0.5, low_watermark=0.5)

    def test_zero_max_buffer_raises(self):
        """Raises ValueError if max_buffer_bytes is zero."""
        with pytest.raises(ValueError, match="max_buffer_bytes must be positive"):
            FlowController(max_buffer_bytes=0)

    def test_negative_max_buffer_raises(self):
        """Raises ValueError if max_buffer_bytes is negative."""
        with pytest.raises(ValueError, match="max_buffer_bytes must be positive"):
            FlowController(max_buffer_bytes=-1)

    def test_watermark_boundary_zero_raises(self):
        """Raises ValueError if low watermark is zero."""
        with pytest.raises(ValueError, match="Watermarks must satisfy"):
            FlowController(high_watermark=0.8, low_watermark=0.0)


class TestFlowControllerAddToBuffer:
    """Tests for adding data to the buffer and WAIT signal generation."""

    def test_add_below_threshold_no_signal(self):
        """Adding data below high watermark produces no signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = fc.add_to_buffer(500)  # 50% < 80%
        assert signal is None
        assert fc.is_ready is True
        assert fc.buffer_size_bytes == 500

    def test_add_crossing_high_watermark_sends_wait(self):
        """Adding data that crosses 80% threshold sends WAIT signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = fc.add_to_buffer(800)  # 80% >= 80% threshold
        assert signal is not None
        assert signal.signal == pb2.WAIT
        assert fc.is_ready is False

    def test_add_exceeding_max_sends_wait(self):
        """Adding data that exceeds max capacity sends WAIT signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = fc.add_to_buffer(1500)  # 150% > 80%
        assert signal is not None
        assert signal.signal == pb2.WAIT
        assert fc.is_ready is False

    def test_add_while_already_waiting_no_signal(self):
        """Adding more data while already in WAIT state produces no new signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # Transition to WAIT
        signal = fc.add_to_buffer(100)  # Already waiting
        assert signal is None
        assert fc.is_ready is False
        assert fc.buffer_size_bytes == 1000

    def test_add_zero_bytes_no_signal(self):
        """Adding zero bytes produces no signal and doesn't change buffer."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = fc.add_to_buffer(0)
        assert signal is None
        assert fc.buffer_size_bytes == 0

    def test_add_negative_bytes_raises(self):
        """Adding negative bytes raises ValueError."""
        fc = FlowController()
        with pytest.raises(ValueError, match="num_bytes must be non-negative"):
            fc.add_to_buffer(-1)

    def test_incremental_adds_cross_threshold(self):
        """Multiple small adds that collectively cross threshold send WAIT."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = None
        for i in range(10):
            signal = fc.add_to_buffer(100)  # Adds 100 each time
            if signal is not None:
                break
        # At 800 bytes (80%), should have sent WAIT on the 8th add
        assert signal is not None
        assert signal.signal == pb2.WAIT
        assert fc.buffer_size_bytes == 800


class TestFlowControllerRemoveFromBuffer:
    """Tests for removing data from buffer and READY signal generation."""

    def test_remove_while_ready_no_signal(self):
        """Removing data while already READY produces no signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(400)
        signal = fc.remove_from_buffer(200)
        assert signal is None
        assert fc.is_ready is True
        assert fc.buffer_size_bytes == 200

    def test_remove_crossing_low_watermark_sends_ready(self):
        """Removing data that drops below 50% threshold sends READY signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # Triggers WAIT at 80%
        assert fc.is_ready is False

        # Remove enough to drop below 50% (500 bytes)
        signal = fc.remove_from_buffer(500)  # Now at 400 bytes = 40% < 50%
        assert signal is not None
        assert signal.signal == pb2.READY
        assert fc.is_ready is True

    def test_remove_above_low_watermark_no_signal(self):
        """Removing data but staying above 50% doesn't send READY."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # Triggers WAIT
        assert fc.is_ready is False

        signal = fc.remove_from_buffer(200)  # Now at 700 bytes = 70% > 50%
        assert signal is None
        assert fc.is_ready is False
        assert fc.buffer_size_bytes == 700

    def test_remove_more_than_buffer_clamps_to_zero(self):
        """Removing more bytes than buffer contains clamps buffer to zero."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # WAIT
        signal = fc.remove_from_buffer(2000)  # Clamps to 0
        assert signal is not None
        assert signal.signal == pb2.READY
        assert fc.buffer_size_bytes == 0

    def test_remove_zero_bytes_no_signal(self):
        """Removing zero bytes produces no signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # WAIT
        signal = fc.remove_from_buffer(0)
        assert signal is None

    def test_remove_negative_bytes_raises(self):
        """Removing negative bytes raises ValueError."""
        fc = FlowController()
        with pytest.raises(ValueError, match="num_bytes must be non-negative"):
            fc.remove_from_buffer(-1)


class TestFlowControllerHysteresis:
    """Tests for the hysteresis behavior (preventing rapid oscillation)."""

    def test_no_oscillation_in_middle_zone(self):
        """Buffer between low and high watermarks doesn't trigger signals."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)

        # Add to 60% - should be READY, no signal
        signal = fc.add_to_buffer(600)
        assert signal is None
        assert fc.is_ready is True

        # Remove to 55% - still READY, no signal
        signal = fc.remove_from_buffer(50)
        assert signal is None
        assert fc.is_ready is True

    def test_full_cycle_ready_wait_ready(self):
        """Full cycle: READY -> WAIT (at 80%) -> READY (below 50%)."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)

        # Start READY
        assert fc.is_ready is True

        # Fill to 80% -> WAIT
        wait_signal = fc.add_to_buffer(800)
        assert wait_signal is not None
        assert wait_signal.signal == pb2.WAIT
        assert fc.is_ready is False

        # Drain partially to 60% -> still WAIT
        signal = fc.remove_from_buffer(200)
        assert signal is None
        assert fc.is_ready is False

        # Drain below 50% -> READY
        ready_signal = fc.remove_from_buffer(200)
        assert ready_signal is not None
        assert ready_signal.signal == pb2.READY
        assert fc.is_ready is True

    def test_multiple_cycles(self):
        """Multiple READY→WAIT→READY cycles work correctly."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)

        for _ in range(3):
            # Fill to WAIT
            fc.set_buffer_size(0)
            fc._state.is_ready = True  # Reset for test
            wait = fc.add_to_buffer(850)
            assert wait is not None
            assert wait.signal == pb2.WAIT

            # Drain to READY
            ready = fc.remove_from_buffer(500)
            assert ready is not None
            assert ready.signal == pb2.READY


class TestFlowControllerSetBufferSize:
    """Tests for set_buffer_size direct assignment."""

    def test_set_above_high_watermark_from_ready(self):
        """Setting buffer above high watermark triggers WAIT."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = fc.set_buffer_size(900)
        assert signal is not None
        assert signal.signal == pb2.WAIT

    def test_set_below_low_watermark_from_wait(self):
        """Setting buffer below low watermark triggers READY."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # WAIT
        signal = fc.set_buffer_size(400)
        assert signal is not None
        assert signal.signal == pb2.READY

    def test_set_in_middle_no_signal(self):
        """Setting buffer in middle zone produces no signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        signal = fc.set_buffer_size(600)
        assert signal is None
        assert fc.is_ready is True

    def test_set_negative_raises(self):
        """Setting negative buffer size raises ValueError."""
        fc = FlowController()
        with pytest.raises(ValueError, match="size_bytes must be non-negative"):
            fc.set_buffer_size(-1)


class TestFlowControllerGetSignal:
    """Tests for get_signal (always returns current state signal)."""

    def test_get_signal_ready(self):
        """get_signal returns READY when in READY state."""
        fc = FlowController()
        signal = fc.get_signal()
        assert signal.signal == pb2.READY

    def test_get_signal_wait(self):
        """get_signal returns WAIT when in WAIT state."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)
        signal = fc.get_signal()
        assert signal.signal == pb2.WAIT


class TestFlowControllerReset:
    """Tests for reset functionality."""

    def test_reset_clears_buffer_and_sets_ready(self):
        """Reset returns controller to initial state."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        fc.add_to_buffer(900)  # WAIT
        assert fc.is_ready is False

        fc.reset()
        assert fc.is_ready is True
        assert fc.buffer_size_bytes == 0


class TestFlowControllerMakeAudioResult:
    """Tests for the make_audio_result helper."""

    def test_wraps_wait_signal(self):
        """make_audio_result wraps WAIT signal into AudioResult."""
        fc = FlowController()
        signal = pb2.FlowControlSignal(signal=pb2.WAIT)
        result = fc.make_audio_result(signal)
        assert result.HasField("flow_control")
        assert result.flow_control.signal == pb2.WAIT

    def test_wraps_ready_signal(self):
        """make_audio_result wraps READY signal into AudioResult."""
        fc = FlowController()
        signal = pb2.FlowControlSignal(signal=pb2.READY)
        result = fc.make_audio_result(signal)
        assert result.HasField("flow_control")
        assert result.flow_control.signal == pb2.READY


class TestFlowControllerThreadSafety:
    """Tests for thread-safe operation."""

    def test_concurrent_add_and_remove(self):
        """Concurrent add/remove operations don't corrupt state."""
        fc = FlowController(max_buffer_bytes=100_000, high_watermark=0.8, low_watermark=0.5)
        errors: list[Exception] = []

        def add_chunks():
            try:
                for _ in range(100):
                    fc.add_to_buffer(100)
            except Exception as e:
                errors.append(e)

        def remove_chunks():
            try:
                for _ in range(100):
                    fc.remove_from_buffer(50)
            except Exception as e:
                errors.append(e)

        threads = [
            threading.Thread(target=add_chunks),
            threading.Thread(target=remove_chunks),
            threading.Thread(target=add_chunks),
            threading.Thread(target=remove_chunks),
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert len(errors) == 0
        # Buffer should be non-negative
        assert fc.buffer_size_bytes >= 0


class TestFlowControllerStateSnapshot:
    """Tests for the state property returning a snapshot."""

    def test_state_returns_copy(self):
        """state property returns a copy, not a reference to internal state."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        state1 = fc.state
        fc.add_to_buffer(500)
        state2 = fc.state

        # state1 should not have been mutated
        assert state1.buffer_size_bytes == 0
        assert state2.buffer_size_bytes == 500

    def test_state_reflects_configuration(self):
        """state property includes the configured max_buffer_bytes."""
        fc = FlowController(max_buffer_bytes=5_000_000)
        state = fc.state
        assert state.max_buffer_bytes == 5_000_000


class TestFlowControllerLastSignalTime:
    """Tests for last_signal_time tracking."""

    def test_signal_updates_last_signal_time(self):
        """State transitions record the time of the signal."""
        fc = FlowController(max_buffer_bytes=1000, high_watermark=0.8, low_watermark=0.5)
        before = time.time()
        fc.add_to_buffer(850)  # WAIT signal
        after = time.time()

        state = fc.state
        assert before <= state.last_signal_time <= after
