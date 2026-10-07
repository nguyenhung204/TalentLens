"""Word-level offline STT → sentence chapters for HR PiP timeline."""

from __future__ import annotations

# Offline transcription and chapter construction for rendered interviews.

import logging
import os
import re
import threading
import wave
from pathlib import Path
from typing import Any

import numpy as np

logger = logging.getLogger(__name__)

_SENTENCE_END = re.compile(r"[.!?…。？！]+$")
_PAUSE_MS_BREAK = 450

_model_lock = threading.Lock()
_cached_backend: Any | None = None
_cached_model_name: str | None = None

# Dedicated inference lock for the offline CPU pass. Kept SEPARATE from the
# realtime whisper.cpp _INFER_LOCK so a long offline re-transcription (tens of
# seconds on CPU for a full answer WAV) can never serialize behind / in front of
# the live GPU partials of the next question. Without this, finalize-time
# offline STT blocked realtime partials for ~30s (observed lock wait 29s).
_OFFLINE_INFER_LOCK = threading.Lock()


def get_offline_whisper_backend() -> Any | None:
    """Process-wide cached WhisperCppBackend (CPU-only) for offline chapter STT.

    Always forces device=cpu. Prefers ``RICH_MEDIA_WHISPER_MODEL`` (default base)
    and resolves weights from ``BAKED_WHISPER_HOME`` when the mount is incomplete.
    Never uses CUDA / fp16 — rich-media-worker images are CPU-only.
    """
    global _cached_backend, _cached_model_name
    model_name = (
        os.environ.get("RICH_MEDIA_WHISPER_MODEL", "").strip()
        or os.environ.get("WHISPER_MODEL", "base").strip()
        or "base"
    )
    # Offline chapters must stay on a small CPU model even if live STT uses turbo.
    # This is post-interview work, so accuracy matters more than realtime
    # latency. Do not silently downgrade a configured offline model to `base`:
    # Vietnamese names and organisations are where small is materially better.

    with _model_lock:
        if _cached_backend is not None and _cached_model_name == model_name:
            return _cached_backend
        from audio.transcription.engines.model_loader import (
            WhisperModelLoader,
            resolve_ggml_path,
        )

        model_dir = _resolve_offline_model_dir(model_name)
        if model_dir is not None:
            os.environ["WHISPER_MODEL_DIR"] = str(model_dir)

        # Device selection for offline transcription
        from audio.transcription.device import resolve_device_and_compute_type

        requested_device = os.environ.get("RICH_MEDIA_WHISPER_DEVICE", "auto").strip().lower()
        device, compute_type = resolve_device_and_compute_type(requested_device)
        os.environ["WHISPER_DEVICE"] = device

        logger.info(
            "Offline STT device selection (rich media chapters): device=%s, compute_type=%s",
            device,
            compute_type,
        )
        # Pass a dedicated lock so this CPU backend never contends with the
        # realtime GPU stream engines on the shared module-wide _INFER_LOCK.
        loader = WhisperModelLoader(
            model_name,
            device,
            compute_type,
            infer_lock=_OFFLINE_INFER_LOCK,
            allow_cpu_heavy=True,
        )
        loader.load()
        if loader.model is None:
            path = resolve_ggml_path(model_name)
            logger.error(
                "Whisper model failed to load for offline chapters "
                "(model=%s path=%s exists=%s)",
                model_name,
                path,
                path.is_file(),
            )
            return None
        _cached_backend = loader.model
        _cached_model_name = model_name
        return _cached_backend


def _resolve_offline_model_dir(model_name: str) -> Path | None:
    """Prefer mount, then image-baked GGML, so chapters never depend on HF download."""
    from audio.transcription.engines.model_loader import resolve_ggml_path

    candidates: list[Path] = []
    for key in ("WHISPER_MODEL_DIR", "BAKED_WHISPER_HOME"):
        raw = os.environ.get(key, "").strip()
        if raw:
            candidates.append(Path(raw))
    candidates.append(Path("/opt/baked-whisper-ggml"))
    candidates.append(Path("/opt/app-home/whisper-ggml"))

    seen: set[str] = set()
    for root in candidates:
        key = str(root.resolve()) if root.exists() else str(root)
        if key in seen:
            continue
        seen.add(key)
        path = resolve_ggml_path(model_name, root)
        if path.is_file():
            return root
    return None

def reset_offline_whisper_cache() -> None:
    """Test helper — clear cached backend."""
    global _cached_backend, _cached_model_name
    with _model_lock:
        _cached_backend = None
        _cached_model_name = None


def load_wav_f32_mono_16k(path: Path) -> np.ndarray:
    """Load WAV as float32 mono @ 16 kHz (whisper input)."""
    with wave.open(str(path), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        rate = wf.getframerate()
        frames = wf.readframes(wf.getnframes())
    if sampwidth == 2:
        pcm = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        pcm = np.frombuffer(frames, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        pcm = np.frombuffer(frames, dtype=np.uint8).astype(np.float32)
        pcm = (pcm - 128.0) / 128.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    if rate != 16000 and rate > 0:
        duration = len(pcm) / float(rate)
        target_len = max(1, int(duration * 16000))
        x_old = np.linspace(0.0, 1.0, num=len(pcm), endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
        pcm = np.interp(x_new, x_old, pcm).astype(np.float32)
    return pcm


def ensure_pcm_wav_16k(src: Path, dest: Path | None = None) -> Path:
    """Normalize any audio/container to mono 16 kHz PCM WAV via ffmpeg.

    Assembled answer objects are often WebM/Opus labeled ``.wav``. Whisper
    chapter STT requires a real RIFF WAV — convert when ``wave.open`` fails.
    """
    import shutil
    import subprocess

    out = dest or src.with_name(src.stem + "_pcm16.wav")
    try:
        with wave.open(str(src), "rb") as wf:
            if wf.getnchannels() >= 1 and wf.getframerate() > 0:
                # Already a readable WAV — resample path handled in load_*.
                if src.resolve() != out.resolve():
                    shutil.copy2(src, out)
                return out if out.is_file() else src
    except wave.Error:
        pass

    ffmpeg = shutil.which("ffmpeg") or "ffmpeg"
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        str(out),
    ]
    proc = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0 or not out.is_file() or out.stat().st_size < 44:
        err = (proc.stderr or "")[-500:]
        raise RuntimeError(f"ffmpeg WAV normalize failed for {src.name}: {err}")
    return out


def wav_duration_ms(path: Path) -> int:
    """Return WAV duration in milliseconds."""
    with wave.open(str(path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate() or 1
        return int(frames / float(rate) * 1000)


def compute_question_timeline_offsets(
    question_indices: list[int],
    *,
    media_start_by_q: dict[int, int] | None = None,
    wav_duration_by_q: dict[int, int] | None = None,
) -> dict[int, int]:
    """Map each question_index → global PiP timeline offset (ms).

    Prefer min(interview_media.start_ms) per question. Fallback: cumulative
    sum of prior answer WAV durations (ordered by question_index).
    """
    media_start_by_q = media_start_by_q or {}
    wav_duration_by_q = wav_duration_by_q or {}
    ordered = sorted(set(question_indices))
    offsets: dict[int, int] = {}
    cumulative = 0
    for qi in ordered:
        if qi in media_start_by_q:
            offsets[qi] = int(media_start_by_q[qi])
            cumulative = max(cumulative, offsets[qi] + int(wav_duration_by_q.get(qi, 0)))
        else:
            offsets[qi] = cumulative
            cumulative += int(wav_duration_by_q.get(qi, 0))
    return offsets


def extract_words_from_segments(raw_segments: list[Any]) -> list[dict[str, Any]]:
    """Map whisper segments/tokens to {word, start, end} (seconds)."""
    words: list[dict[str, Any]] = []
    for seg in raw_segments or []:
        nested = getattr(seg, "words", None) or getattr(seg, "tokens", None)
        if nested:
            for tok in nested:
                text = str(
                    getattr(tok, "word", None)
                    or getattr(tok, "text", None)
                    or tok
                    or ""
                ).strip()
                if not text:
                    continue
                t0 = getattr(tok, "t0", None)
                t1 = getattr(tok, "t1", None)
                if t0 is not None and t1 is not None:
                    start = float(t0) / 100.0
                    end = float(t1) / 100.0
                else:
                    start = float(getattr(tok, "start", 0.0) or 0.0)
                    end = float(getattr(tok, "end", start) or start)
                words.append({"word": text, "start": start, "end": end})
            continue

        text = str(getattr(seg, "text", "") or "").strip()
        if not text:
            continue
        t0 = getattr(seg, "t0", None)
        t1 = getattr(seg, "t1", None)
        if t0 is not None and t1 is not None:
            start = float(t0) / 100.0
            end = float(t1) / 100.0
        else:
            start = float(getattr(seg, "start", 0.0) or 0.0)
            end = float(getattr(seg, "end", start) or start)
        parts = text.split()
        if len(parts) <= 1:
            words.append({"word": text, "start": start, "end": max(end, start)})
            continue
        span = max(end - start, 0.05)
        step = span / len(parts)
        for i, part in enumerate(parts):
            w_start = start + i * step
            w_end = start + (i + 1) * step
            words.append({"word": part, "start": w_start, "end": w_end})
    return words


def words_to_sentences(
    words: list[dict[str, Any]],
    *,
    pause_break_ms: int = _PAUSE_MS_BREAK,
) -> list[dict[str, Any]]:
    """Group words into sentences by punctuation / pause heuristics."""
    if not words:
        return []
    sentences: list[dict[str, Any]] = []
    buf: list[dict[str, Any]] = []
    for i, w in enumerate(words):
        buf.append(w)
        text = str(w.get("word") or "")
        next_w = words[i + 1] if i + 1 < len(words) else None
        pause_ms = 0
        if next_w is not None:
            pause_ms = int(
                max(0.0, float(next_w["start"]) - float(w["end"])) * 1000
            )
        end_punct = bool(_SENTENCE_END.search(text))
        long_pause = pause_ms >= pause_break_ms
        last = next_w is None
        if end_punct or long_pause or last:
            joined = " ".join(str(x.get("word") or "").strip() for x in buf).strip()
            if joined:
                sentences.append(
                    {
                        "sentence_text": joined,
                        "start_ms": int(float(buf[0]["start"]) * 1000),
                        "end_ms": int(float(buf[-1]["end"]) * 1000),
                    }
                )
            buf = []
    return sentences


def transcribe_words_offline(
    wav_path: Path,
    *,
    language: str | None = None,
    initial_prompt: str = "",
) -> list[dict[str, Any]]:
    """Run offline whisper.cpp with token-level max_len=1 for word timings."""
    backend = get_offline_whisper_backend()
    if backend is None:
        return []

    audio = load_wav_f32_mono_16k(wav_path)
    if audio.size == 0:
        return []

    params_extra = {
        "max_len": 1,
        "print_timestamps": True,
        "initial_prompt": initial_prompt[:500] or None,
    }
    try:
        raw_segments, _info = backend.transcribe(
            audio,
            language=language if language in ("vi", "en") else None,
            beam_size=1,
            **params_extra,
        )
    except TypeError:
        raw_segments, _info = backend.transcribe(
            audio,
            language=language if language in ("vi", "en") else None,
            beam_size=1,
        )
    except Exception as exc:  # noqa: BLE001
        # Older pywhispercpp builds reject unknown whisper_full_params fields.
        logger.warning("Offline chapter transcribe retry without extras: %s", exc)
        raw_segments, _info = backend.transcribe(
            audio,
            language=language if language in ("vi", "en") else None,
            beam_size=1,
        )
    return extract_words_from_segments(list(raw_segments or []))


_NOISE_TAGS = frozenset(
    {
        "blank_audio",
        "blank audio",
        "silence",
        "music",
        "applause",
        "crickets",
        "crickets chirping",
    }
)


def is_noise_chapter_text(text: str) -> bool:
    """True when STT produced a noise/wrapper tag instead of speech."""
    raw = (text or "").strip()
    if not raw:
        return True
    if re.fullmatch(r"\(.*\)", raw) or re.fullmatch(r"\[.*\]", raw):
        return True
    cleaned = scrub_chapter_noise_wrappers(raw)
    if not cleaned:
        return True
    folded = cleaned.casefold().strip("[]() ")
    if folded in _NOISE_TAGS:
        return True
    # Short text whose *every* token is a known noise tag (not substring /
    # single-token-in-sentence — "music theory" must stay).
    if len(cleaned) < 40:
        tokens = {
            t.strip("[]().,!?")
            for t in folded.split()
            if t.strip("[]().,!?")
        }
        if tokens and tokens <= _NOISE_TAGS:
            return True
    return False


def scrub_chapter_noise_wrappers(text: str) -> str:
    """Strip Whisper noise wrappers; keep surrounding real speech when present."""
    cleaned = (text or "").strip()
    cleaned = re.sub(
        r"^\((?:[^)]*(?:crickets|silence|music|applause|blank[ _]?audio)[^)]*)\)\s*",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(
        r"^\[(?:[^\]]*(?:crickets|silence|music|applause|blank[ _]?audio)[^\]]*)\]\s*",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"\*+[^*]*\*+", " ", cleaned)
    cleaned = re.sub(r"\[[^\]]*\]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def transcribe_answer_text_offline(
    wav_path: Path,
    *,
    language: str | None = None,
    retain_rejected: bool = False,
) -> str:
    """Full-utterance offline transcript for evaluation, independent of chapters."""
    from audio.transcription.hypothesis import is_degenerate_hypothesis

    backend = get_offline_whisper_backend()
    if backend is None:
        return ""
    audio = load_wav_f32_mono_16k(wav_path)
    if audio.size == 0:
        return ""
    try:
        segments, _info = backend.transcribe(
            audio,
            language=language if language in ("vi", "en") else None,
            beam_size=5,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Offline answer transcribe failed: %s", exc)
        return ""
    joined = re.sub(
        r"\s+",
        " ",
        " ".join(str(getattr(seg, "text", "") or "") for seg in segments or []),
    ).strip()
    # Final safety net: a loop split across single-word chapters ("đi nào" ×N)
    # survives per-chapter checks but is caught once re-joined. Never write back
    # a degenerate loop as the candidate's answer.
    if joined and is_degenerate_hypothesis(joined):
        logger.info(
            "Offline answer text rejected (degenerate/loop): %s",
            joined[:120],
        )
        return joined if retain_rejected else ""
    return joined


def build_chapters_for_qa(
    wav_path: Path,
    *,
    question_index: int,
    timeline_offset_ms: int = 0,
    language: str | None = None,
    initial_prompt: str = "",
) -> list[dict[str, Any]]:
    """Transcribe one answer WAV → sentence chapters with global timeline offset."""
    # Lazy import (matches model_loader pattern): keeps module import free of the
    # audio package __init__ chain (minio, etc.) for CPU-only worker environments.
    from audio.transcription.hypothesis import is_degenerate_repetition

    normalized = ensure_pcm_wav_16k(wav_path)
    words = transcribe_words_offline(
        normalized, language=language, initial_prompt=initial_prompt
    )
    sentences = words_to_sentences(words)
    chapters: list[dict[str, Any]] = []
    for i, sent in enumerate(sentences):
        text = str(sent["sentence_text"] or "").strip()
        if is_noise_chapter_text(text):
            continue
        text = scrub_chapter_noise_wrappers(text)
        if not text:
            continue
        # Offline decode has no context bias but the greedy pass can still loop
        # a token on over-hot / compressed audio ("đi nào, đi nào, …"). Drop the
        # chapter so the loop never reaches the transcript or PiP timeline.
        if is_degenerate_repetition(text):
            logger.info(
                "Offline chapter dropped (degenerate repetition): %s",
                text[:80],
            )
            continue
        chapters.append(
            {
                "question_index": question_index,
                "sentence_index": i,
                "start_ms": int(sent["start_ms"]) + int(timeline_offset_ms),
                "end_ms": int(sent["end_ms"]) + int(timeline_offset_ms),
                "sentence_text": text,
            }
        )
    # Re-index after filtering blanks.
    for i, ch in enumerate(chapters):
        ch["sentence_index"] = i
    return chapters
