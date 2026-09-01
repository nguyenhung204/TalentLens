"""VieNeu-TTS adapter — v3.3.0 Turbo ONNX, bilingual Vi+En true-stream mini-WAV PCM16.

Forces ``backend="onnx"`` so inference stays torch-free and does not steal
CUDA VRAM from whisper.cpp.

VieNeu v3.3.0 uses a Qwen3 talker backbone + sea-g2p phonemizer that switches
between Vietnamese and English G2P in a single inference pass.  Mixed sentences
like "Bạn có kinh nghiệm với React và Node.js không?" are spoken naturally
without splitting across engines.

True streaming: ``infer_stream`` emits a playable RIFF WAV every ~300ms,
cut at a zero-crossing inside a 280–320ms window (no click/pop, no fade).
Default precision is int8 (fastest on CPU); use VIENEU_PRECISION=fp32 for
maximum vocoder quality.
"""

from __future__ import annotations

import io
import logging
import os
import threading
import time
import wave
from typing import Any, Generator

import numpy as np

from piper_tts import split_sentences
from tts_text_normalize import normalize_mixed_language_text
from config_loader import cfg

logger = logging.getLogger(__name__)

DEFAULT_SAMPLE_RATE = 48_000
# Đoan Trang: Nữ · Bắc · Phong cách tự nhiên — warm, conversational, strong En–Vi code-switching.
DEFAULT_VOICE_VI = "Đoan Trang"
DEFAULT_STYLE_VI = "tu_nhien"
FALLBACK_VOICE = "Đoan Trang"

# Constants sourced from platform_settings at runtime via cfg.
# These module-level names are read once at class-instantiation; VieNeuTTSEngine
# reads live values from cfg directly in _infer_kwargs so hot-reloads take effect.
_SHORT_UTTERANCE_CHARS = 800
_TARGET_PEAK = 0.88

# True-stream pack targets — not exposed in admin UI (infrastructure tuning).
FIRST_CHUNK_SECONDS = 0.50
STREAM_CHUNK_SECONDS = 1.50
ZERO_CROSS_WINDOW_SECONDS = 0.050
EDGE_FADE_MS = 4.0


class VieNeuTTSError(Exception):
    """Raised when VieNeu engine init or synthesis fails."""


def _env(name: str, default: str) -> str:
    return os.environ.get(name, default).strip() or default


def _rss_mb() -> float | None:
    try:
        import resource

        # Linux: ru_maxrss is KiB; macOS: bytes — treat large values as bytes.
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if rss > 10_000_000:
            return rss / (1024.0 * 1024.0)
        return rss / 1024.0
    except Exception:  # noqa: BLE001
        return None


def apply_edge_fade(
    samples: np.ndarray,
    sample_rate: int,
    fade_ms: float | None = None,
    *,
    lead: bool = True,
    trail: bool = True,
) -> np.ndarray:
    """Linear edge fade (default ~4ms) on selected pack edges only.

    Internal stream pack cuts skip fade so gapless playback stays loud and
    continuous; only utterance lead/trail edges are ducked to avoid clicks.
    """
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    if fade_ms is None:
        fade_ms = cfg.getfloat("tts.vieneu.edge_fade_ms", EDGE_FADE_MS)
    if not lead and not trail:
        return audio
    n = int(sample_rate * max(fade_ms, 0.0) / 1000.0)
    if n <= 0 or audio.size < 2 * n:
        return audio
    out = audio.copy()
    ramp = np.linspace(0.0, 1.0, n, dtype=np.float32)
    if lead:
        out[:n] *= ramp
    if trail:
        out[-n:] *= ramp[::-1]
    return out


def normalize_peak(audio: np.ndarray, target_peak: float | None = None) -> np.ndarray:
    """Gently raise quiet synthesis without reducing already-loud audio."""
    samples = np.asarray(audio, dtype=np.float32).reshape(-1)
    if target_peak is None:
        target_peak = cfg.getfloat("tts.vieneu.target_peak", _TARGET_PEAK)
    if samples.size == 0:
        return samples
    peak = float(np.max(np.abs(samples)))
    if peak < 1e-6 or peak >= target_peak:
        return samples
    return samples * (target_peak / peak)


def find_zero_crossing_cut(
    samples: np.ndarray,
    target: int,
    window: int,
) -> int:
    """Return cut index near ``target`` at a zero-crossing (or min |x|).

    Searches ``[target - window, target + window]`` clamped to array bounds.
    Prefers a sign change closest to ``target``; else lowest absolute sample.
    """
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    n = int(audio.size)
    if n <= 1:
        return max(0, n)
    target = int(np.clip(target, 1, n))
    window = max(0, int(window))
    lo = max(1, target - window)
    hi = min(n, target + window + 1)
    best_zc: int | None = None
    best_zc_dist = n + 1
    best_abs = lo
    best_abs_val = float(abs(audio[lo]))
    for i in range(lo, hi):
        a = float(audio[i - 1])
        b = float(audio[i])
        dist = abs(i - target)
        if a == 0.0 or b == 0.0 or (a < 0.0) != (b < 0.0):
            if dist < best_zc_dist:
                best_zc_dist = dist
                best_zc = i
        aval = abs(b)
        if aval < best_abs_val:
            best_abs_val = aval
            best_abs = i
    return best_zc if best_zc is not None else best_abs


def float32_to_wav_pcm16(
    audio_f32: np.ndarray,
    sample_rate: int,
    *,
    fade_lead: bool = False,
    fade_trail: bool = False,
) -> bytes:
    """Quantize float32 [-1, 1] to mono 16-bit PCM WAV (RIFF header included)."""
    samples = normalize_peak(np.asarray(audio_f32, dtype=np.float32).reshape(-1))
    if fade_lead or fade_trail:
        samples = apply_edge_fade(
            samples,
            sample_rate,
            lead=fade_lead,
            trail=fade_trail,
        )
    if samples.size == 0:
        return b""
    audio_i16 = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(int(sample_rate))
        wav_file.writeframes(audio_i16.tobytes())
    return buf.getvalue()


class VieNeuTTSEngine:
    """Sync VieNeu wrapper with infer lock + true-stream mini-WAVs."""

    def __init__(
        self,
        *,
        backend: str | None = None,
        voice_vi: str | None = None,
        style: str | None = None,
        style_vi: str | None = None,
        sample_rate: int | None = None,
        engine: Any | None = None,
    ) -> None:
        self._backend = (backend or _env("VIENEU_BACKEND", "onnx")).lower()
        # Voice/style resolved live from cfg on each call; store override only.
        self._voice_vi_override = voice_vi
        self._style_vi_override = style_vi or style
        # Expose properties that warm-up code reads once at boot.
        self._voice_vi = voice_vi or cfg.get("tts.vieneu.voice_vi", DEFAULT_VOICE_VI)
        legacy_style = style or _env("VIENEU_STYLE", "")
        self._style_vi = (
            style_vi
            or _env("VIENEU_STYLE_VI", "")
            or legacy_style
            or cfg.get("tts.vieneu.style_vi", DEFAULT_STYLE_VI)
        )
        self._sample_rate = sample_rate or int(
            _env("VIENEU_SAMPLE_RATE", str(DEFAULT_SAMPLE_RATE))
        )
        self._precision = cfg.get("tts.vieneu.precision", "int8")
        self._infer_lock = threading.Lock()
        self._engine = engine
        self._warmed = False

    @property
    def warmed(self) -> bool:
        return self._warmed

    def resolve_voice(self, voice_hint: str, live_voice_vi: str | None = None) -> str:
        """Map any voice hint to a VieNeu preset name."""
        configured = (
            live_voice_vi
            or self._voice_vi_override
            or cfg.get("tts.vieneu.voice_vi", DEFAULT_VOICE_VI)
        )
        hint = (voice_hint or "").strip().lower()
        if hint in (
            "vi", "vi-vn", "vietnamese", "en", "en-us", "en-gb", "english", "default", "",
        ):
            return configured
        return voice_hint.strip() or configured

    def resolve_style(self, voice_hint: str) -> str:
        return self._style_vi_override or cfg.get(
            "tts.vieneu.style_vi", DEFAULT_STYLE_VI
        )

    def _preset_voice_names(self, engine: Any) -> list[str]:
        """Return the canonical short voice names the engine actually accepts.

        VieNeu v3.3.0's list_preset_voices() yields (long_label, short_name)
        tuples.  Only the short_name (index 1) is accepted by infer/infer_stream.
        """
        names: list[str] = []
        list_fn = getattr(engine, "list_preset_voices", None)
        if callable(list_fn):
            try:
                for item in list_fn() or []:
                    if isinstance(item, (tuple, list)) and len(item) >= 2:
                        # Prefer the short name (index 1) — the long label at
                        # index 0 is display-only and rejected by infer().
                        short = str(item[1]).strip()
                        if short:
                            names.append(short)
                    elif isinstance(item, str) and item.strip():
                        names.append(item.strip())
            except Exception as exc:  # noqa: BLE001
                logger.debug("list_preset_voices failed: %s", exc)
        stored = getattr(engine, "_preset_voices", None)
        if isinstance(stored, dict):
            names.extend(str(k) for k in stored.keys())
        seen: set[str] = set()
        out: list[str] = []
        for n in names:
            if n not in seen:
                seen.add(n)
                out.append(n)
        return out

    def _ensure_known_voice(self, engine: Any, voice: str) -> str:
        requested = (voice or "").strip()
        names = self._preset_voice_names(engine)
        if not names:
            return requested or FALLBACK_VOICE
        if requested in names:
            return requested
        lowered = {n.casefold(): n for n in names}
        if requested.casefold() in lowered:
            return lowered[requested.casefold()]
        fallback = FALLBACK_VOICE if FALLBACK_VOICE in names else names[0]
        logger.warning(
            "[VieNeu-TTS] Voice %r not in presets — using %r. Available: %s",
            requested,
            fallback,
            names,
        )
        return fallback

    def _ensure_engine(self) -> Any:
        if self._engine is not None:
            return self._engine
        try:
            from vieneu import Vieneu  # type: ignore[import-untyped]
        except ImportError as exc:
            raise VieNeuTTSError(
                "vieneu package is not installed. Install with: pip install vieneu"
            ) from exc

        precision = self._precision
        logger.info(
            "[VieNeu-TTS] Loading v3 Turbo (backend=%s precision=%s)...",
            self._backend,
            precision,
        )
        try:
            self._engine = Vieneu(backend=self._backend, precision=precision)
        except TypeError:
            try:
                self._engine = Vieneu(backend=self._backend)
            except TypeError:
                self._engine = Vieneu()
        except Exception as exc:  # noqa: BLE001
            raise VieNeuTTSError(f"VieNeu engine init failed: {exc}") from exc
        return self._engine

    def bootstrap_warmup(self) -> None:
        """Load models + bilingual infer so first speak has ~0 load cost.

        Runs one Vietnamese sentence and one mixed En–Vi sentence to warm up
        both the Vi and En G2P paths of the sea-g2p phonemizer.
        """
        rss_before = _rss_mb()
        engine = self._ensure_engine()
        self._voice_vi = self._ensure_known_voice(engine, self._voice_vi)
        sample_rate = self._resolve_sample_rate(engine)
        logger.info(
            "[VieNeu-TTS] Executing bilingual warm-up (voice=%s/%s sr=%d precision=%s)...",
            self._voice_vi,
            self._style_vi,
            sample_rate,
            self._precision,
        )
        with self._infer_lock:
            # Warm up Vietnamese path.
            list(
                self._stream_sentence_wavs(
                    "Khởi động hệ thống.",
                    self._voice_vi,
                    self._style_vi,
                    engine,
                )
            )
            # Warm up bilingual code-switching path (En terms inside Vi sentence).
            list(
                self._stream_sentence_wavs(
                    "Bạn có kinh nghiệm với React và Node.js không?",
                    self._voice_vi,
                    self._style_vi,
                    engine,
                )
            )
        self._warmed = True
        rss_after = _rss_mb()
        if rss_before is not None and rss_after is not None:
            logger.info(
                "[VieNeu-TTS] Bilingual warm-up complete (voice=%s sr=%d rss_mb=%.0f→%.0f).",
                self._voice_vi,
                sample_rate,
                rss_before,
                rss_after,
            )
        else:
            logger.info(
                "[VieNeu-TTS] Bilingual warm-up complete (voice=%s/%s sr=%d).",
                self._voice_vi,
                self._style_vi,
                sample_rate,
            )

    def _infer_kwargs(self, voice: str, style: str) -> dict[str, Any]:
        # Read live from cfg so hot-reloads take effect on next utterance.
        silence_p = cfg.getfloat("tts.vieneu.silence_p", 0.35)
        temperature = cfg.getfloat("tts.vieneu.temperature", 0.75)
        kwargs: dict[str, Any] = {
            "voice": voice,
            "temperature": temperature,
            "silence_p": silence_p,
        }
        if style:
            kwargs["style"] = style
        return kwargs

    def _resolve_sample_rate(self, engine: Any) -> int:
        sr_attr = getattr(engine, "sample_rate", None) or getattr(
            engine, "sampling_rate", None
        )
        if sr_attr:
            return int(sr_attr)
        return self._sample_rate

    def _stream_sentence_wavs(
        self,
        text: str,
        voice: str,
        style: str,
        engine: Any,
    ) -> Generator[bytes, None, None]:
        """Yield mini-WAVs (~300ms) cut at zero-crossings for low TTFB."""
        sample_rate = self._resolve_sample_rate(engine)
        first_samples = max(
            1,
            int(
                cfg.getfloat("tts.vieneu.first_chunk_seconds", FIRST_CHUNK_SECONDS)
                * sample_rate
            ),
        )
        chunk_samples = max(
            first_samples,
            int(
                cfg.getfloat("tts.vieneu.stream_chunk_seconds", STREAM_CHUNK_SECONDS)
                * sample_rate
            ),
        )
        window = max(
            1,
            int(
                cfg.getfloat(
                    "tts.vieneu.zero_cross_window_seconds",
                    ZERO_CROSS_WINDOW_SECONDS,
                )
                * sample_rate
            ),
        )
        kwargs = self._infer_kwargs(voice, style)
        started = time.perf_counter()
        first_yield = True
        pending = np.zeros(0, dtype=np.float32)
        wav_count = 0

        def emit_cut(need: int, *, fade_lead: bool, fade_trail: bool) -> bytes | None:
            nonlocal pending
            if pending.size < need:
                return None
            cut = find_zero_crossing_cut(pending, need, window)
            cut = max(1, min(cut, int(pending.size)))
            chunk = pending[:cut]
            pending = pending[cut:]
            return float32_to_wav_pcm16(
                chunk,
                sample_rate,
                fade_lead=fade_lead,
                fade_trail=fade_trail,
            )

        cls_stream = getattr(type(engine), "infer_stream", None)
        if callable(cls_stream):
            stream_fn = engine.infer_stream
            stream_iter = None
            try:
                stream_iter = stream_fn(text, **kwargs)
            except TypeError:
                try:
                    stream_iter = stream_fn(text, voice=voice)
                except Exception:  # noqa: BLE001
                    stream_iter = None
            except Exception:  # noqa: BLE001
                stream_iter = None

            if stream_iter is not None:
                for frame in stream_iter:
                    arr = np.asarray(frame, dtype=np.float32).reshape(-1)
                    if arr.size == 0:
                        continue
                    pending = (
                        np.concatenate([pending, arr]) if pending.size else arr
                    )
                    need = first_samples if first_yield else chunk_samples
                    while pending.size >= need:
                        wav = emit_cut(
                            need,
                            fade_lead=first_yield,
                            fade_trail=False,
                        )
                        if not wav:
                            break
                        wav_count += 1
                        if first_yield:
                            logger.info(
                                "[VieNeu-TTS] first_audio_ms=%.0f chars=%d "
                                "voice=%s style=%s sr=%d",
                                (time.perf_counter() - started) * 1000.0,
                                len(text),
                                voice,
                                style,
                                sample_rate,
                            )
                            first_yield = False
                        yield wav
                        need = chunk_samples
                if pending.size > 0:
                    wav = float32_to_wav_pcm16(
                        pending,
                        sample_rate,
                        fade_lead=first_yield,
                        fade_trail=True,
                    )
                    pending = np.zeros(0, dtype=np.float32)
                    if wav:
                        wav_count += 1
                        if first_yield:
                            logger.info(
                                "[VieNeu-TTS] first_audio_ms=%.0f chars=%d "
                                "voice=%s style=%s sr=%d",
                                (time.perf_counter() - started) * 1000.0,
                                len(text),
                                voice,
                                style,
                                sample_rate,
                            )
                        yield wav
                logger.info(
                    "[VieNeu-TTS] sentence done ms=%.0f chars=%d wavs=%d voice=%s",
                    (time.perf_counter() - started) * 1000.0,
                    len(text),
                    wav_count,
                    voice,
                )
                return

        # Fallback: blocking full-sentence infer.
        try:
            result = engine.infer(text, **kwargs)
        except TypeError:
            result = engine.infer(text, voice=voice)
        if isinstance(result, tuple) and len(result) >= 2:
            audio, sr = result[0], result[1]
            if sr:
                sample_rate = int(sr)
        else:
            audio = result
        audio_f32 = normalize_peak(np.asarray(audio, dtype=np.float32).reshape(-1))
        wav = float32_to_wav_pcm16(
            audio_f32,
            sample_rate,
            fade_lead=True,
            fade_trail=True,
        )
        if wav:
            logger.info(
                "[VieNeu-TTS] first_audio_ms=%.0f chars=%d voice=%s style=%s (blocking)",
                (time.perf_counter() - started) * 1000.0,
                len(text),
                voice,
                style,
            )
            yield wav

    def synthesize_stream(
        self,
        text: str,
        voice_hint: str = "vi",
    ) -> Generator[bytes, None, None]:
        """Yield true-stream mini-WAVs per sentence (worker-thread safe)."""
        clean_all = normalize_mixed_language_text((text or "").strip())
        if not clean_all:
            return
        # Short bridging lines: synthesize as one unit (no sentence restart seams).
        if len(clean_all) <= cfg.getint(
            "tts.vieneu.short_utterance_chars", _SHORT_UTTERANCE_CHARS
        ):
            sentences = [clean_all]
        else:
            sentences = split_sentences(clean_all, min_words=6)
        if not sentences:
            return
        engine = self._ensure_engine()
        # Read voice/style live from cfg (hot-reloadable).
        live_voice_vi = self._voice_vi_override or cfg.get("tts.vieneu.voice_vi", DEFAULT_VOICE_VI)
        live_style_vi = self._style_vi_override or cfg.get("tts.vieneu.style_vi", DEFAULT_STYLE_VI)
        voice = self._ensure_known_voice(engine, self.resolve_voice(voice_hint, live_voice_vi))
        style = live_style_vi
        logger.info(
            "[VieNeu-TTS] synthesize hint=%s voice=%s style=%s sentences=%d chars=%d",
            voice_hint,
            voice,
            style,
            len(sentences),
            len(clean_all),
        )
        for sentence in sentences:
            clean = sentence.strip()
            if not clean or len(clean) < 2:
                continue
            with self._infer_lock:
                yield from self._stream_sentence_wavs(clean, voice, style, engine)


def try_create_vieneu_engine() -> VieNeuTTSEngine | None:
    """Construct + warm-up; return None on any failure (caller falls back)."""
    try:
        engine = VieNeuTTSEngine()
        engine.bootstrap_warmup()
        return engine
    except Exception as exc:  # noqa: BLE001
        logger.critical(
            "VieNeu-TTS bootstrap failed (%s) — falling back to Piper",
            exc,
            exc_info=True,
        )
        return None
