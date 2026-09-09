"""FFmpeg PiP stitch: remux chunks → concat demuxer → screen+camera overlay.

Camera audio is mapped from input 1 ([1:a]). Optional persisted TTS WAVs are
extra inputs mixed with adelay+amix+alimiter in the same filter_complex pass.
WebM/MediaRecorder timeslices are NOT independently decodable (EBML header only
in the first cluster) — raw-concat all slices for a track, then remux once to
CFR MP4.
"""

from __future__ import annotations

# FFmpeg composition primitives; database and worker concerns stay elsewhere.

import logging
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)


def _ffmpeg_bin() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def _cfr_vsync_args() -> list[str]:
    """Force constant frame rate on FFmpeg 4.x and 5+/7.

    Prefer string ``cfr`` (works on 4.4+). Avoid ``-fps_mode`` alone so older
    images keep working; newer FFmpeg only warns that ``-vsync`` is deprecated.
    """
    return ["-vsync", "cfr"]


def _write_concat_list(paths: list[Path], list_file: Path) -> None:
    lines = []
    for p in paths:
        escaped = str(p.resolve()).replace("'", r"'\''")
        lines.append(f"file '{escaped}'")
    list_file.write_text("\n".join(lines) + "\n", encoding="utf-8")


def concat_mediarecorder_webm(chunks: list[Path], dest: Path) -> bool:
    """Binary-concat MediaRecorder WebM timeslices (header lives in chunk 0)."""
    if not chunks:
        return False
    try:
        with dest.open("wb") as out:
            for src in chunks:
                out.write(src.read_bytes())
        return dest.is_file() and dest.stat().st_size > 0
    except OSError as exc:
        logger.warning("Raw WebM concat failed for %s: %s", dest.name, exc)
        return False


# Final PiP quality knobs. Remux is intermediate; stitch pass is what HR watches.
_REMUX_PRESET = "veryfast"
_REMUX_CRF = "20"
_STITCH_PRESET = "faster"
_STITCH_CRF = "18"
# Camera PiP box: 16:9 target with letterbox — never stretch faces.
_CAM_PIP_W = 720
_CAM_PIP_H = 405
_OVERLAY_INSET = 24
# Hide top-edge VP8 timeslice tear macroblocks common after WebM raw-concat.
_CAM_TOP_CROP_PX = 8
_ANULLSRC = "anullsrc=channel_layout=stereo:sample_rate=44100"
_WEBM_EBML_MAGIC = b"\x1a\x45\xdf\xa3"


@dataclass(frozen=True)
class TtsClip:
    """Persisted AI TTS clip aligned to the session / PiP timeline."""

    path: Path
    start_ms: int


def _remux_input_flags() -> list[str]:
    """Tolerate corrupt WebM cluster edges from MediaRecorder timeslices."""
    return [
        "-fflags",
        "+genpts+igndts+discardcorrupt",
        "-err_detect",
        "ignore_err",
    ]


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


def remux_chunk_to_cfr_mp4(src: Path, dest: Path, *, timeout: int = 600) -> bool:
    """Re-encode one file to H.264/AAC CFR 30fps for safe playback."""
    ffmpeg = _ffmpeg_bin()
    cmd = [
        ffmpeg,
        "-y",
        *_remux_input_flags(),
        "-i",
        str(src),
        *_cfr_vsync_args(),
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        _REMUX_PRESET,
        "-crf",
        _REMUX_CRF,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        str(dest),
    ]
    # Some screen shares have no audio — allow video-only remux.
    proc = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=timeout)
    if proc.returncode == 0 and dest.is_file() and dest.stat().st_size > 0:
        return True

    cmd_video_only = [
        ffmpeg,
        "-y",
        *_remux_input_flags(),
        "-i",
        str(src),
        *_cfr_vsync_args(),
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        _REMUX_PRESET,
        "-crf",
        _REMUX_CRF,
        "-pix_fmt",
        "yuv420p",
        "-an",
        "-movflags",
        "+faststart",
        str(dest),
    ]
    proc2 = subprocess.run(
        cmd_video_only, check=False, capture_output=True, text=True, timeout=timeout
    )
    if proc2.returncode != 0:
        logger.warning(
            "Remux failed for %s: %s",
            src.name,
            (proc2.stderr or proc.stderr or "")[-1500:],
        )
        return False
    return dest.is_file() and dest.stat().st_size > 0


def _remux_contiguous_chunks(
    chunks: list[Path], work_dir: Path, prefix: str
) -> list[Path]:
    """Remux MediaRecorder timeslices into a single CFR mp4.

    Timesliced WebM clusters after the first lack EBML headers — remuxing each
    slice alone keeps only ~timeslice seconds of video. Concatenate first.
    """
    if not chunks:
        return []

    try:
        if len(chunks) == 1:
            dest = work_dir / f"{prefix}_cfr_0000.mp4"
            if remux_chunk_to_cfr_mp4(chunks[0], dest):
                return [dest]
            return []

        raw = work_dir / f"{prefix}_raw_concat.webm"
        if not concat_mediarecorder_webm(chunks, raw):
            return []
        dest = work_dir / f"{prefix}_cfr_0000.mp4"
        if remux_chunk_to_cfr_mp4(raw, dest):
            return [dest]

        # Fallback: remux individually (may only keep chunk 0) then concat demuxer.
        logger.warning(
            "Raw-concat remux failed for %s (%d slices); falling back per-chunk",
            prefix,
            len(chunks),
        )
        out: list[Path] = []
        for i, src in enumerate(chunks):
            piece = work_dir / f"{prefix}_cfr_{i:04d}.mp4"
            try:
                if remux_chunk_to_cfr_mp4(src, piece):
                    out.append(piece)
            except subprocess.TimeoutExpired:
                logger.warning("Remux timeout for %s", src)
            except FileNotFoundError:
                logger.error("ffmpeg binary not found")
                return []
        return out
    except FileNotFoundError:
        logger.error("ffmpeg binary not found")
        return []
    except subprocess.TimeoutExpired:
        logger.warning("Remux timeout for %s track", prefix)
        return []


def split_mediarecorder_epochs(chunks: list[Path]) -> list[list[Path]]:
    """Split chunks when a pause/resume starts a new WebM recording.

    A MediaRecorder timeslice after the first chunk has no EBML header. A
    resumed recorder does have one, and raw-concatenating that second header
    into the middle of the first recording makes FFmpeg stop or lose frames.
    """
    epochs: list[list[Path]] = []
    current: list[Path] = []
    for chunk in chunks:
        try:
            with chunk.open("rb") as stream:
                starts_new_recording = stream.read(4) == _WEBM_EBML_MAGIC
        except OSError:
            starts_new_recording = False
        if current and starts_new_recording:
            epochs.append(current)
            current = []
        current.append(chunk)
    if current:
        epochs.append(current)
    return epochs


def remux_chunks(chunks: list[Path], work_dir: Path, prefix: str) -> list[Path]:
    """Remux each MediaRecorder epoch, then let the MP4 concat join them."""
    epochs = split_mediarecorder_epochs(chunks)
    if len(epochs) <= 1:
        return _remux_contiguous_chunks(chunks, work_dir, prefix)

    logger.info("Remuxing %d %s MediaRecorder epochs", len(epochs), prefix)
    remuxed: list[Path] = []
    for index, epoch in enumerate(epochs):
        remuxed.extend(
            _remux_contiguous_chunks(
                epoch,
                work_dir,
                f"{prefix}_epoch_{index:04d}",
            )
        )
    return remuxed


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


def stitch_pip_from_chunks(
    *,
    screen_chunks: list[Path],
    camera_chunks: list[Path],
    output_path: Path,
    work_dir: Path,
    tts_clips: list[TtsClip] | None = None,
) -> bool:
    """Remux → concat → overlay; mic from camera + optional delayed TTS amix."""
    clips = list(tts_clips or [])
    if not screen_chunks and not camera_chunks:
        logger.warning("No screen or camera chunks to stitch")
        return False

    single_track = False
    if not screen_chunks:
        screen_chunks = list(camera_chunks)
        single_track = True
    if not camera_chunks:
        camera_chunks = list(screen_chunks)
        single_track = True

    screen_cfr = remux_chunks(screen_chunks, work_dir, "screen")
    camera_cfr = (
        screen_cfr if single_track else remux_chunks(camera_chunks, work_dir, "camera")
    )
    if not screen_cfr or not camera_cfr:
        logger.error("No remuxed chunks available for PiP")
        return False

    screen_list = work_dir / "screen_list.txt"
    camera_list = work_dir / "camera_list.txt"
    _write_concat_list(screen_cfr, screen_list)
    _write_concat_list(camera_cfr, camera_list)

    video_duration_ms = sum(probe_duration_ms(p) for p in screen_cfr)
    if video_duration_ms <= 0:
        video_duration_ms = sum(probe_duration_ms(p) for p in camera_cfr)
    logger.info(
        "PiP stitch video_duration_ms=%d tts_clips=%d",
        video_duration_ms,
        len(clips),
    )

    ffmpeg = _ffmpeg_bin()
    if single_track:
        return _stitch_single_track(
            ffmpeg, screen_list, output_path, clips, video_duration_ms
        )

    # Prefer camera mic; on missing [1:a] inject anullsrc (Fatal crash otherwise).
    if _stitch_dual(
        ffmpeg,
        screen_list,
        camera_list,
        output_path,
        clips,
        video_duration_ms,
        use_anullsrc=False,
    ):
        return True

    logger.warning("PiP stitch with camera audio failed, retrying anullsrc mic base")
    return _stitch_dual(
        ffmpeg,
        screen_list,
        camera_list,
        output_path,
        clips,
        video_duration_ms,
        use_anullsrc=True,
    )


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


def probe_duration_ms(path: Path) -> int:
    """Best-effort duration via ffprobe."""
    ffprobe = shutil.which("ffprobe") or "ffprobe"
    try:
        proc = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return int(float(proc.stdout.strip()) * 1000)
    except Exception as exc:  # noqa: BLE001
        logger.debug("ffprobe failed: %s", exc)
    return 0
