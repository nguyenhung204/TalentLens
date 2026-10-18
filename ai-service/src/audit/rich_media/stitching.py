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
from pathlib import Path

from .pip_compose import (  # noqa: F401 — re-exported (pip_stitch alias)
    _ANULLSRC,
    _CAM_PIP_H,
    _CAM_PIP_W,
    _CAM_TOP_CROP_PX,
    _OVERLAY_INSET,
    _STITCH_CRF,
    _STITCH_PRESET,
    TtsClip,
    _assign_tts_indices,
    _camera_pip_filter,
    _cfr_vsync_args,
    _encode_tail,
    _run_ffmpeg,
    _stitch_dual,
    _stitch_single_track,
    _stitch_single_track_anull,
    _video_overlay_filter,
    build_pip_audio_filter,
)

logger = logging.getLogger(__name__)


def _ffmpeg_bin() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def _write_concat_list(paths: list[Path], list_file: Path) -> None:
    lines = []
    for p in paths:
        escaped = str(p.resolve()).replace("'", r"'\''")
        lines.append(f"file '{escaped}'")
    list_file.write_text("\n".join(lines) + "\n", encoding="utf-8")


def concat_mediarecorder_chunks(chunks: list[Path], dest: Path) -> bool:
    """Binary-concat MediaRecorder timeslices of one recording epoch.

    WebM: the EBML header lives in chunk 0. Safari fragmented MP4: chunk 0
    carries ``ftyp``+``moov``, later chunks are ``moof``+``mdat`` fragments, so
    a byte-concat is a valid fMP4 as well.
    """
    if not chunks:
        return False
    try:
        with dest.open("wb") as out:
            for src in chunks:
                out.write(src.read_bytes())
        return dest.is_file() and dest.stat().st_size > 0
    except OSError as exc:
        logger.warning("Raw chunk concat failed for %s: %s", dest.name, exc)
        return False


# Backwards-compatible name (tests / scripts import it).
concat_mediarecorder_webm = concat_mediarecorder_chunks


_REMUX_PRESET = "veryfast"
_REMUX_CRF = "20"
_WEBM_EBML_MAGIC = b"\x1a\x45\xdf\xa3"
_MP4_FTYP = b"ftyp"
_MP4_SUFFIXES = {".mp4", ".m4v", ".m4a", ".mov"}


def _starts_new_recording(head: bytes) -> bool:
    """A chunk that opens a container: WebM EBML magic or MP4 ``ftyp`` box."""
    return head[:4] == _WEBM_EBML_MAGIC or head[4:8] == _MP4_FTYP


def _concat_suffix(chunks: list[Path]) -> str:
    """Raw-concat file extension matching the chunk container (ffmpeg probes
    by content, but a ``.webm`` name on fMP4 misleads demuxer selection)."""
    for chunk in chunks:
        try:
            with chunk.open("rb") as stream:
                head = stream.read(8)
        except OSError:
            continue
        if head[4:8] == _MP4_FTYP:
            return ".mp4"
        if head[:4] == _WEBM_EBML_MAGIC:
            return ".webm"
    suffix = (chunks[0].suffix or "").lower() if chunks else ""
    return ".mp4" if suffix in _MP4_SUFFIXES else ".webm"


def _remux_input_flags() -> list[str]:
    """Tolerate corrupt WebM cluster edges from MediaRecorder timeslices."""
    return [
        "-fflags",
        "+genpts+igndts+discardcorrupt",
        "-err_detect",
        "ignore_err",
    ]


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

        raw = work_dir / f"{prefix}_raw_concat{_concat_suffix(chunks)}"
        if not concat_mediarecorder_chunks(chunks, raw):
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
    """Split chunks when a pause/resume starts a new recording.

    A MediaRecorder timeslice after the first chunk has no container header.
    A resumed recorder does (WebM EBML magic, or an MP4 ``ftyp`` box at bytes
    4:8 on Safari), and raw-concatenating that second header into the middle
    of the first recording makes FFmpeg stop or lose frames.
    """
    epochs: list[list[Path]] = []
    current: list[Path] = []
    for chunk in chunks:
        try:
            with chunk.open("rb") as stream:
                starts_new_recording = _starts_new_recording(stream.read(8))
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


def stitch_pip_from_chunks(
    *,
    screen_chunks: list[Path],
    camera_chunks: list[Path],
    output_path: Path,
    work_dir: Path,
    tts_clips: list[TtsClip] | None = None,
    errors: list[str] | None = None,
) -> bool:
    """Remux → concat → overlay; mic from camera + optional delayed TTS amix.

    ``errors`` (optional) collects a short reason for each failed FFmpeg pass
    so the caller can persist it in ``interview_pip_media.error_message``.
    """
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

    screen_ms = sum(probe_duration_ms(p) for p in screen_cfr)
    camera_ms = (
        screen_ms if single_track else sum(probe_duration_ms(p) for p in camera_cfr)
    )
    # The recording lasts as long as its longest track: a screen share that
    # stopped early is padded (last frame cloned) under the camera.
    video_duration_ms = max(screen_ms, camera_ms)
    screen_pad_ms = max(0, camera_ms - screen_ms) if screen_ms > 0 else 0
    # Silent mic only when ffprobe *shows* no audio stream; unknown = has audio.
    mic_present = any(has_audio_stream(p) is not False for p in camera_cfr)
    logger.info(
        "PiP stitch video_duration_ms=%d screen_ms=%d camera_ms=%d "
        "screen_pad_ms=%d mic_present=%s tts_clips=%d",
        video_duration_ms,
        screen_ms,
        camera_ms,
        screen_pad_ms,
        mic_present,
        len(clips),
    )

    ffmpeg = _ffmpeg_bin()
    if single_track:
        return _stitch_single_track(
            ffmpeg,
            screen_list,
            output_path,
            clips,
            video_duration_ms,
            mic_present=mic_present,
            errors=errors,
        )

    # A camera with a mic must keep it: a failure is reported, never retried
    # with silent audio (that shipped "ready" recordings without the voice).
    # anullsrc is the mic base only when the camera input has no audio stream.
    if not mic_present:
        logger.warning("Camera input has no audio stream; using anullsrc mic base")
    return _stitch_dual(
        ffmpeg,
        screen_list,
        camera_list,
        output_path,
        clips,
        video_duration_ms,
        use_anullsrc=not mic_present,
        screen_pad_ms=screen_pad_ms,
        errors=errors,
    )


def has_audio_stream(path: Path) -> bool | None:
    """True/False when ffprobe can tell whether ``path`` has an audio stream;
    None when probing itself failed (callers must not assume silence)."""
    ffprobe = shutil.which("ffprobe") or "ffprobe"
    try:
        proc = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "a",
                "-show_entries",
                "stream=index",
                "-of",
                "csv=p=0",
                str(path),
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except Exception as exc:  # noqa: BLE001
        logger.debug("ffprobe audio check failed: %s", exc)
        return None
    if proc.returncode != 0:
        return None
    return bool(proc.stdout.strip())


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
