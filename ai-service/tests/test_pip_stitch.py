"""Unit tests for PiP remux / concat helpers (no real ffmpeg required)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.pip_stitch import (
    _camera_pip_filter,
    _cfr_vsync_args,
    _remux_input_flags,
    build_pip_audio_filter,
    concat_mediarecorder_webm,
    probe_duration_ms,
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


def _mp4_box(kind: bytes, payload: bytes = b"") -> bytes:
    return (8 + len(payload)).to_bytes(4, "big") + kind + payload


def test_split_epochs_at_a_resumed_safari_mp4_ftyp(tmp_path: Path):
    first = tmp_path / "c0.mp4"
    frag = tmp_path / "c1.mp4"
    resumed = tmp_path / "c2.mp4"
    resumed_frag = tmp_path / "c3.mp4"
    first.write_bytes(_mp4_box(b"ftyp", b"iso5") + _mp4_box(b"moov"))
    frag.write_bytes(_mp4_box(b"moof") + _mp4_box(b"mdat", b"xx"))
    resumed.write_bytes(_mp4_box(b"ftyp", b"iso5") + _mp4_box(b"moov"))
    resumed_frag.write_bytes(_mp4_box(b"moof") + _mp4_box(b"mdat", b"yy"))

    epochs = split_mediarecorder_epochs([first, frag, resumed, resumed_frag])

    assert epochs == [[first, frag], [resumed, resumed_frag]]


def test_remux_names_raw_concat_by_container_for_mp4(tmp_path: Path):
    a = tmp_path / "a.mp4"
    b = tmp_path / "b.mp4"
    a.write_bytes(_mp4_box(b"ftyp", b"iso5") + _mp4_box(b"moov"))
    b.write_bytes(_mp4_box(b"moof") + _mp4_box(b"mdat"))
    calls: list[Path] = []

    def fake_remux(src: Path, dest: Path, *, timeout: int = 600) -> bool:
        calls.append(src)
        dest.write_bytes(b"mp4")
        return True

    with patch("audit.pip_stitch.remux_chunk_to_cfr_mp4", side_effect=fake_remux):
        out = remux_chunks([a, b], tmp_path, "camera")

    assert len(out) == 1
    assert calls[0].name == "camera_raw_concat.mp4"


def test_camera_only_pip_when_no_screen_track(tmp_path: Path):
    cam = tmp_path / "camera_0000.webm"
    cam.write_bytes(b"\x1a\x45\xdf\xa3cam")
    remuxed: list[str] = []

    def fake_remux_chunks(chunks, work_dir, prefix):
        remuxed.append(prefix)
        out = work_dir / f"{prefix}.mp4"
        out.write_bytes(b"mp4")
        return [out]

    with patch("audit.pip_stitch.remux_chunks", side_effect=fake_remux_chunks), patch(
        "audit.pip_stitch.probe_duration_ms", return_value=5000
    ), patch(
        "audit.pip_stitch._stitch_single_track", return_value=True
    ) as single, patch("audit.pip_stitch._stitch_dual") as dual:
        ok = stitch_pip_from_chunks(
            screen_chunks=[],
            camera_chunks=[cam],
            output_path=tmp_path / "pip.mp4",
            work_dir=tmp_path,
        )

    assert ok is True
    assert remuxed == ["screen"]  # one track only, no overlay pass
    single.assert_called_once()
    dual.assert_not_called()


_FFMPEG = shutil.which("ffmpeg")


@pytest.mark.skipif(_FFMPEG is None, reason="ffmpeg binary not installed")
def test_real_fragmented_mp4_two_epochs_remux_to_full_length(tmp_path: Path):
    """Safari-style fMP4 timeslices (2 recorder epochs) survive stitching."""

    def make_fmp4(dest: Path, seconds: int, freq: int) -> None:
        subprocess.run(
            [
                _FFMPEG, "-y", "-v", "error",
                "-f", "lavfi", "-i", f"testsrc=size=320x240:rate=30:duration={seconds}",
                "-f", "lavfi", "-i", f"sine=frequency={freq}:duration={seconds}",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30",
                "-c:a", "aac", "-shortest",
                "-movflags", "frag_keyframe+empty_moov+default_base_moof",
                "-frag_duration", "1000000",
                str(dest),
            ],
            check=True,
            capture_output=True,
        )

    def slice_fragments(src: Path, prefix: str) -> list[Path]:
        """Cut an fMP4 at moof boundaries like MediaRecorder timeslices."""
        data = src.read_bytes()
        offsets: list[int] = []
        pos = 0
        while pos + 8 <= len(data):
            size = int.from_bytes(data[pos : pos + 4], "big")
            if data[pos + 4 : pos + 8] == b"moof":
                offsets.append(pos)
            if size <= 0:
                break
            pos += size
        cuts = [0, *offsets[1:], len(data)]
        out = []
        for i in range(len(cuts) - 1):
            piece = tmp_path / f"{prefix}_{i:02d}.mp4"
            piece.write_bytes(data[cuts[i] : cuts[i + 1]])
            out.append(piece)
        return out

    first = tmp_path / "epoch1.mp4"
    second = tmp_path / "epoch2.mp4"
    make_fmp4(first, 3, 440)
    make_fmp4(second, 2, 880)
    chunks = slice_fragments(first, "e1") + slice_fragments(second, "e2")
    assert len(split_mediarecorder_epochs(chunks)) == 2

    remuxed = remux_chunks(chunks, tmp_path, "camera")
    total = sum(probe_duration_ms(p) for p in remuxed)
    assert len(remuxed) == 2
    assert total >= 4500
