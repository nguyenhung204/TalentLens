"""Unit tests for PiP remux / concat helpers (no real ffmpeg required)."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.pip_stitch import (
    _camera_pip_filter,
    _cfr_vsync_args,
    _remux_input_flags,
    build_pip_audio_filter,
    concat_mediarecorder_webm,
    remux_chunks,
    split_mediarecorder_epochs,
    stitch_pip_from_chunks,
)


def test_cfr_vsync_args_are_ffmpeg4_compatible():
    assert _cfr_vsync_args() == ["-vsync", "cfr"]


def test_remux_input_flags_discard_corrupt_clusters():
    flags = _remux_input_flags()
    assert "+genpts+igndts+discardcorrupt" in flags
    assert "ignore_err" in flags


def test_camera_pip_filter_preserves_aspect_with_pad():
    filt = _camera_pip_filter()
    assert "force_original_aspect_ratio=decrease" in filt
    assert "pad=720:405" in filt
    assert "setsar=1" in filt
    assert "crop=iw:ih-8:0:8" in filt
    assert "scale=480:360" not in filt
    assert "pad=480:270" not in filt


def test_build_pip_audio_filter_amix_gotchas():
    filt = build_pip_audio_filter(
        mic_stream="[1:a]",
        tts_inputs=[(2, 2500), (3, 15000)],
        video_duration_ms=60_000,
    )
    assert "adelay=2500:all=1" in filt
    assert "adelay=15000:all=1" in filt
    assert "atrim=0:60.000" in filt
    assert "normalize=0" in filt
    assert "alimiter=limit=0.95" in filt
    assert "amix=inputs=3" in filt
    assert "duration=first" in filt
    assert "[aout]" in filt


def test_build_pip_audio_filter_drops_tts_past_eof():
    filt = build_pip_audio_filter(
        mic_stream="[1:a]",
        tts_inputs=[(2, 2500), (3, 90_000)],
        video_duration_ms=60_000,
    )
    assert "adelay=2500:all=1" in filt
    assert "adelay=90000" not in filt
    assert "amix=inputs=2" in filt


def test_build_pip_audio_filter_mic_only():
    filt = build_pip_audio_filter(mic_stream="[1:a]", tts_inputs=[])
    assert "amix" not in filt
    assert "[aout]" in filt


def test_concat_mediarecorder_webm_joins_bytes(tmp_path: Path):
    a = tmp_path / "a.webm"
    b = tmp_path / "b.webm"
    a.write_bytes(b"HEAD")
    b.write_bytes(b"TAIL")
    dest = tmp_path / "out.webm"
    assert concat_mediarecorder_webm([a, b], dest) is True
    assert dest.read_bytes() == b"HEADTAIL"


def test_split_mediarecorder_epochs_at_a_resumed_webm_header(tmp_path: Path):
    initial = tmp_path / "initial.webm"
    initial_slice = tmp_path / "initial-slice.webm"
    resumed = tmp_path / "resumed.webm"
    resumed_slice = tmp_path / "resumed-slice.webm"
    initial.write_bytes(b"\x1a\x45\xdf\xa3first")
    initial_slice.write_bytes(b"cluster")
    resumed.write_bytes(b"\x1a\x45\xdf\xa3second")
    resumed_slice.write_bytes(b"cluster")

    epochs = split_mediarecorder_epochs(
        [initial, initial_slice, resumed, resumed_slice]
    )

    assert epochs == [[initial, initial_slice], [resumed, resumed_slice]]


def test_remux_chunks_raw_concats_before_single_remux(tmp_path: Path):
    src_a = tmp_path / "a.webm"
    src_b = tmp_path / "b.webm"
    src_a.write_bytes(b"fake-a")
    src_b.write_bytes(b"fake-b")

    calls: list[Path] = []

    def fake_remux(src: Path, dest: Path, *, timeout: int = 600) -> bool:
        calls.append(src)
        dest.write_bytes(b"mp4")
        return True

    with patch("audit.pip_stitch.remux_chunk_to_cfr_mp4", side_effect=fake_remux):
        out = remux_chunks([src_a, src_b], tmp_path, "screen")

    assert len(out) == 1
    assert out[0].name.startswith("screen_cfr_")
    assert len(calls) == 1
    assert calls[0].name == "screen_raw_concat.webm"
    assert calls[0].read_bytes() == b"fake-afake-b"


def test_remux_chunks_single_file_skips_concat(tmp_path: Path):
    src = tmp_path / "only.webm"
    src.write_bytes(b"one")

    def fake_remux(src_path: Path, dest: Path, *, timeout: int = 600) -> bool:
        dest.write_bytes(b"mp4")
        return True

    with patch("audit.pip_stitch.remux_chunk_to_cfr_mp4", side_effect=fake_remux):
        out = remux_chunks([src], tmp_path, "camera")

    assert len(out) == 1


def test_remux_chunks_falls_back_per_chunk_when_concat_remux_fails(tmp_path: Path):
    src_a = tmp_path / "a.webm"
    src_b = tmp_path / "b.webm"
    src_a.write_bytes(b"fake")
    src_b.write_bytes(b"fake")

    def fake_remux(src: Path, dest: Path, *, timeout: int = 600) -> bool:
        if "raw_concat" in src.name:
            return False
        if src.name == "a.webm":
            dest.write_bytes(b"mp4")
            return True
        return False

    with patch("audit.pip_stitch.remux_chunk_to_cfr_mp4", side_effect=fake_remux):
        out = remux_chunks([src_a, src_b], tmp_path, "screen")

    assert len(out) == 1
    assert out[0].name.startswith("screen_cfr_")


def test_stitch_returns_false_when_no_chunks(tmp_path: Path):
    ok = stitch_pip_from_chunks(
        screen_chunks=[],
        camera_chunks=[],
        output_path=tmp_path / "out.mp4",
        work_dir=tmp_path,
    )
    assert ok is False
