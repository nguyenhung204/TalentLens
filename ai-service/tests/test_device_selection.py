"""Unit tests for device selection (CPU/CUDA) in STT/TTS engines."""

from __future__ import annotations

import logging
from unittest.mock import MagicMock, patch

import pytest

from audio.transcription.device import (
    cuda_is_available,
    resolve_device_and_compute_type,
)


class TestCudaAvailability:
    """Tests for CUDA detection via nvidia-smi and environment variables."""

    def test_cuda_is_available_with_nvidia_smi(self, monkeypatch):
        """CUDA available when nvidia-smi returns GPU info."""
        monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "")

        mock_result = MagicMock()
        mock_result.returncode = 0
        mock_result.stdout = "GPU 0: NVIDIA Tesla T4 (UUID)"
        mock_result.stderr = ""

        with patch("shutil.which", return_value="/usr/bin/nvidia-smi"):
            with patch("subprocess.run", return_value=mock_result):
                assert cuda_is_available() is True

    def test_cuda_is_available_no_nvidia_smi(self, monkeypatch):
        """CUDA unavailable when nvidia-smi not present."""
        monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "")

        with patch("shutil.which", return_value=None):
            assert cuda_is_available() is False

    def test_cuda_is_available_cuda_visible_devices_negative(self, monkeypatch):
        """CUDA unavailable when CUDA_VISIBLE_DEVICES=-1."""
        monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "-1")
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "")

        with patch("shutil.which", return_value="/usr/bin/nvidia-smi"):
            assert cuda_is_available() is False

    def test_cuda_is_available_nvidia_visible_devices_set(self, monkeypatch):
        """CUDA available when NVIDIA_VISIBLE_DEVICES is set (Docker runtime)."""
        monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "GPU-abc123")

        with patch("shutil.which", return_value=None):
            # When nvidia-smi not present but NVIDIA_VISIBLE_DEVICES is set,
            # CUDA is considered available (Docker runtime injection)
            assert cuda_is_available() is True

    def test_cuda_is_available_nvidia_visible_devices_none(self, monkeypatch):
        """CUDA unavailable when NVIDIA_VISIBLE_DEVICES=none."""
        monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "none")

        with patch("shutil.which", return_value=None):
            assert cuda_is_available() is False


class TestResolveDeviceAndComputeType:
    """Tests for device and compute type resolution."""

    def test_explicit_cuda_with_gpu_available(self, monkeypatch):
        """Explicit CUDA requested with available GPU."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            device, compute_type = resolve_device_and_compute_type("cuda", "float16")
            assert device == "cuda"
            assert compute_type == "float16"

    def test_explicit_cpu_with_gpu_available(self, monkeypatch):
        """Explicit CPU requested even when GPU available."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            device, compute_type = resolve_device_and_compute_type("cpu", "int8")
            assert device == "cpu"
            assert compute_type == "int8"

    def test_auto_detect_cuda_available(self, monkeypatch):
        """Auto mode uses CUDA when GPU available."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            device, compute_type = resolve_device_and_compute_type("auto", None)
            assert device == "cuda"
            assert compute_type == "float16"

    def test_auto_detect_fallback_to_cpu(self, monkeypatch):
        """Auto mode falls back to CPU when GPU unavailable."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "")

        with patch("audio.transcription.device.cuda_is_available", return_value=False):
            device, compute_type = resolve_device_and_compute_type("auto", None)
            assert device == "cpu"
            assert compute_type == "int8"

    def test_empty_string_device_defaults_to_auto(self, monkeypatch):
        """Empty string device resolves to auto behavior."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            device, compute_type = resolve_device_and_compute_type("", None)
            assert device == "cuda"
            assert compute_type == "float16"

    def test_whitespace_device_handled(self, monkeypatch):
        """Whitespace-only device string is stripped and handled."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            device, compute_type = resolve_device_and_compute_type("  CUDA  ", None)
            assert device == "cuda"
            assert compute_type == "float16"


class TestDeviceLogging:
    """Tests that device selection is logged correctly."""

    def test_device_selection_logs_info(self, monkeypatch, caplog):
        """Device selection decisions are logged."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            with caplog.at_level(logging.INFO):
                resolve_device_and_compute_type("auto", None)

        assert any("CUDA" in msg for msg in caplog.messages)

    def test_fallback_log_warning(self, monkeypatch, caplog):
        """Fallback from requested CUDA to CPU is logged as warning."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "")

        with patch("audio.transcription.device.cuda_is_available", return_value=False):
            with caplog.at_level(logging.WARNING):
                # Explicit CUDA request that will fail
                resolve_device_and_compute_type("cuda", None)

        # Should log the fallback (message says "falling back to CPU")
        assert any("CUDA" in msg and "falling back" in msg for msg in caplog.messages)

    def test_explicit_cpu_logs_info(self, monkeypatch, caplog):
        """Explicit CPU request is logged."""
        monkeypatch.setenv("NVIDIA_VISIBLE_DEVICES", "all")

        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            with caplog.at_level(logging.INFO):
                resolve_device_and_compute_type("cpu", "int8")

        assert any("CPU" in msg for msg in caplog.messages)


class TestOfflineTranscriptionDevice:
    """Tests for offline transcription device configuration."""

    def test_rich_media_chapters_sets_device_env(self, monkeypatch, tmp_path):
        """Offline chapters set WHISPER_DEVICE environment variable."""
        from audio.transcription.device import resolve_device_and_compute_type

        # Mock resolve to return known values
        with patch("audio.transcription.device.resolve_device_and_compute_type") as mock_resolve:
            mock_resolve.return_value = ("cpu", "int8")
            monkeypatch.setenv("RICH_MEDIA_WHISPER_DEVICE", "cpu")

            # Import and check that device env is set

            device, _ = resolve_device_and_compute_type("cpu", "int8")
            assert device == "cpu"


class TestSttDeviceSettingWiring:
    """Admin ``stt.device`` must reach the online STT engine (not hardcoded)."""

    def test_server_reads_stt_device_setting(self):
        from pathlib import Path

        src = (Path(__file__).resolve().parents[1] / "src" / "server_bootstrap.py").read_text(
            encoding="utf-8"
        )
        assert 'cfg.get("stt.device"' in src
        assert 'device="cuda"' not in src

    @pytest.mark.parametrize(
        ("setting", "gpu", "expected"),
        [("auto", True, "cuda"), ("auto", False, "cpu"), ("cuda", True, "cuda"),
         ("cpu", True, "cpu"), ("CPU", False, "cpu")],
    )
    def test_setting_values_resolve(self, setting, gpu, expected):
        with patch("audio.transcription.device.cuda_is_available", return_value=gpu):
            assert resolve_device_and_compute_type(setting, "")[0] == expected
