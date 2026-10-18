"""FFmpeg PiP composition commands: overlay, TTS amix and encode passes.

Split from :mod:`audit.rich_media.stitching` (chunk remux/epochs stay there).
"""

from __future__ import annotations

import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger("audit.rich_media.stitching")


def _cfr_vsync_args() -> list[str]:
    """Force constant frame rate on FFmpeg 4.x and 5+/7."""
    return ["-vsync", "cfr"]


# Final PiP quality knobs. Remux is intermediate; stitch pass is what HR watches.
_STITCH_PRESET = "faster"
_STITCH_CRF = "18"
# Camera PiP box: 16:9 target with letterbox — never stretch faces.
_CAM_PIP_W = 720
_CAM_PIP_H = 405
_OVERLAY_INSET = 24
# Hide top-edge VP8 timeslice tear macroblocks common after WebM raw-concat.
_CAM_TOP_CROP_PX = 8
_ANULLSRC = "anullsrc=channel_layout=stereo:sample_rate=44100"


@dataclass(frozen=True)
class TtsClip:
    """Persisted AI TTS clip aligned to the session / PiP timeline."""

    path: Path
    start_ms: int


def _camera_pip_filter() -> str:
    """Scale camera to fit a fixed 16:9 PiP box without distorting aspect."""
    w, h = _CAM_PIP_W, _CAM_PIP_H
    crop = _CAM_TOP_CROP_PX
    # Use literal pad targets (not ow/oh) and setsar=1 so FFmpeg 6/7 never
    # sees an input larger than the pad box after aspect-fit scale.
    return (
        f"fps=30,"
        f"crop=iw:ih-{crop}:0:{crop},"
        f"scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
        f"setsar=1,"
        f"pad={w}:{h}:({w}-iw)/2:({h}-ih)/2:black"
    )


def build_pip_audio_filter(
    *,
    mic_stream: str,
    tts_inputs: list[tuple[int, int]],
    video_duration_ms: int | None = None,
) -> str:
    """Build audio filtergraph nodes ending in ``[aout]``.

    ``tts_inputs`` is ``[(ffmpeg_input_index, start_ms), ...]``.

    Hard rules (amix gotchas):
    - ``adelay=MS:all=1`` so mono TTS delays all channels
    - ``atrim=0:D`` when ``video_duration_ms`` is set — clamp delayed TTS to
      the MediaRecorder timeline (no AI voice past EOF)
    - ``normalize=0`` so candidate mic is not ducked by N inputs
    - ``alimiter=limit=0.95`` to catch additive peaks
    - ``duration=first`` so output length follows the mic/video track
    """
    if not tts_inputs:
        return f"{mic_stream}aresample=async=1,apad[aout]"

    dur_sec: float | None = None
    if video_duration_ms is not None and video_duration_ms > 0:
        dur_sec = max(0.001, float(video_duration_ms) / 1000.0)

    parts: list[str] = [
        f"{mic_stream}aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[mic]"
    ]
    labels = ["[mic]"]
    for i, (inp, start_ms) in enumerate(tts_inputs, start=1):
        delay = max(0, int(start_ms))
        if dur_sec is not None and delay >= int(dur_sec * 1000):
            continue
        delayed = f"tts{i}d"
        lab = f"tts{i}"
        parts.append(
            f"[{inp}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,"
            f"adelay={delay}:all=1[{delayed}]"
        )
        if dur_sec is not None:
            parts.append(f"[{delayed}]atrim=0:{dur_sec:.3f},asetpts=PTS-STARTPTS[{lab}]")
        else:
            parts.append(f"[{delayed}]anull[{lab}]")
        labels.append(f"[{lab}]")

    if len(labels) == 1:
        # All TTS clips were past EOF — mic only.
        parts.append("[mic]anull[aout]")
        return ";".join(parts)

    n = len(labels)
    parts.append(
        f"{''.join(labels)}amix=inputs={n}:duration=first:"
        f"dropout_transition=2:normalize=0[amixed]"
    )
    parts.append("[amixed]alimiter=limit=0.95[aout]")
    return ";".join(parts)


def _assign_tts_indices(
    tts_clips: list[TtsClip],
    *,
    first_input_index: int,
    video_duration_ms: int | None = None,
) -> tuple[list[str], list[tuple[int, int]]]:
    args: list[str] = []
    refs: list[tuple[int, int]] = []
    idx = first_input_index
    max_start = (
        int(video_duration_ms)
        if video_duration_ms is not None and video_duration_ms > 0
        else None
    )
    for clip in tts_clips:
        if not clip.path.is_file():
            logger.warning("Skipping missing TTS clip: %s", clip.path)
            continue
        start_ms = max(0, int(clip.start_ms))
        if max_start is not None and start_ms >= max_start:
            logger.info(
                "Dropping TTS clip past video EOF: start_ms=%d duration_ms=%d path=%s",
                start_ms,
                max_start,
                clip.path.name,
            )
            continue
        args.extend(["-i", str(clip.path)])
        refs.append((idx, start_ms))
        idx += 1
    return args, refs


def _video_overlay_filter() -> str:
    inset = _OVERLAY_INSET
    return (
        "[0:v]fps=30[v0];"
        f"[1:v]{_camera_pip_filter()}[cam];"
        f"[v0][cam]overlay=W-w-{inset}:H-h-{inset}:eof_action=pass[vout]"
    )


def _run_ffmpeg(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=1800)


def _encode_tail(output_path: Path) -> list[str]:
    return [
        *_cfr_vsync_args(),
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        _STITCH_PRESET,
        "-crf",
        _STITCH_CRF,
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        "-shortest",
        str(output_path),
    ]


def _stitch_single_track(
    ffmpeg: str,
    screen_list: Path,
    output_path: Path,
    tts_clips: list[TtsClip],
    video_duration_ms: int = 0,
) -> bool:
    tts_args, tts_refs = _assign_tts_indices(
        tts_clips,
        first_input_index=1,
        video_duration_ms=video_duration_ms or None,
    )
    if not tts_refs:
        cmd = [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(screen_list),
            *_encode_tail(output_path),
        ]
    else:
        audio = build_pip_audio_filter(
            mic_stream="[0:a]",
            tts_inputs=tts_refs,
            video_duration_ms=video_duration_ms or None,
        )
        cmd = [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(screen_list),
            *tts_args,
            "-filter_complex",
            audio,
            "-map",
            "0:v",
            "-map",
            "[aout]",
            *_encode_tail(output_path),
        ]
    try:
        proc = _run_ffmpeg(cmd)
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
        logger.error("Single-track stitch failed: %s", exc)
        return False
    if proc.returncode != 0:
        # Mic missing on single track — retry with anullsrc.
        if tts_refs:
            return _stitch_single_track_anull(
                ffmpeg, screen_list, output_path, tts_clips, video_duration_ms
            )
        logger.error("Single-track stitch failed: %s", (proc.stderr or "")[-2000:])
        return False
    return output_path.is_file() and output_path.stat().st_size > 0


def _stitch_single_track_anull(
    ffmpeg: str,
    screen_list: Path,
    output_path: Path,
    tts_clips: list[TtsClip],
    video_duration_ms: int = 0,
) -> bool:
    # Inputs: 0=video, 1=anullsrc, 2..=tts
    tts_args, tts_refs = _assign_tts_indices(
        tts_clips,
        first_input_index=2,
        video_duration_ms=video_duration_ms or None,
    )
    audio = build_pip_audio_filter(
        mic_stream="[1:a]",
        tts_inputs=tts_refs,
        video_duration_ms=video_duration_ms or None,
    )
    cmd = [
        ffmpeg,
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(screen_list),
        "-f",
        "lavfi",
        "-i",
        _ANULLSRC,
        *tts_args,
        "-filter_complex",
        audio,
        "-map",
        "0:v",
        "-map",
        "[aout]",
        *_encode_tail(output_path),
    ]
    proc = _run_ffmpeg(cmd)
    if proc.returncode != 0:
        logger.error("Single-track anullsrc stitch failed: %s", (proc.stderr or "")[-2000:])
        return False
    return output_path.is_file() and output_path.stat().st_size > 0


def _stitch_dual(
    ffmpeg: str,
    screen_list: Path,
    camera_list: Path,
    output_path: Path,
    tts_clips: list[TtsClip],
    video_duration_ms: int = 0,
    *,
    use_anullsrc: bool,
) -> bool:
    video = _video_overlay_filter()
    if use_anullsrc:
        # 0=screen, 1=camera, 2=anullsrc, 3..=tts
        tts_args, tts_refs = _assign_tts_indices(
            tts_clips,
            first_input_index=3,
            video_duration_ms=video_duration_ms or None,
        )
        audio = build_pip_audio_filter(
            mic_stream="[2:a]",
            tts_inputs=tts_refs,
            video_duration_ms=video_duration_ms or None,
        )
        cmd = [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(screen_list),
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(camera_list),
            "-f",
            "lavfi",
            "-i",
            _ANULLSRC,
            *tts_args,
            "-filter_complex",
            f"{video};{audio}",
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            *_encode_tail(output_path),
        ]
    else:
        # 0=screen, 1=camera, 2..=tts
        tts_args, tts_refs = _assign_tts_indices(
            tts_clips,
            first_input_index=2,
            video_duration_ms=video_duration_ms or None,
        )
        audio = build_pip_audio_filter(
            mic_stream="[1:a]",
            tts_inputs=tts_refs,
            video_duration_ms=video_duration_ms or None,
        )
        cmd = [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(screen_list),
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(camera_list),
            *tts_args,
            "-filter_complex",
            f"{video};{audio}",
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            *_encode_tail(output_path),
        ]

    try:
        proc = _run_ffmpeg(cmd)
    except FileNotFoundError:
        logger.error("ffmpeg binary not found")
        return False
    except subprocess.TimeoutExpired:
        logger.error("ffmpeg PiP stitch timed out")
        return False

    if proc.returncode != 0:
        if not use_anullsrc:
            logger.warning(
                "PiP stitch with camera audio failed: %s",
                (proc.stderr or "")[-2000:],
            )
        else:
            logger.error("FFmpeg PiP anullsrc stitch failed: %s", (proc.stderr or "")[-2000:])
        return False
    return output_path.is_file() and output_path.stat().st_size > 0
