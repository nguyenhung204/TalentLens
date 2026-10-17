"""VieNeu-TTS adapter — v3.3.0 Turbo ONNX, bilingual Vi+En true-stream mini-WAV PCM16.

Forces ``backend="onnx"`` so inference stays torch-free and does not steal
CUDA VRAM from whisper.cpp.

VieNeu v3.3.0 uses a Qwen3 talker backbone + sea-g2p phonemizer that switches
between Vietnamese and English G2P in a single inference pass.  Mixed sentences
like "Bạn có kinh nghiệm với React và Node.js không?" are spoken naturally
without splitting across engines.

True streaming: ``infer_stream`` frames are re-packed into playable RIFF WAVs
cut at a zero-crossing (no click/pop, no fade on internal seams).

Two properties are load-bearing for gapless playback and must not regress:

1. **One gain per utterance.**  Peak normalization is computed once from the
   first emitted pack and then held (``_UtteranceGain``); it may only ramp
   *down*, starting at a seam, when a louder later pack would otherwise clip.
   Normalizing each pack independently makes adjacent packs land on different
   gains, which the browser renders as a level step at every seam — audible as
   choppy / robotic speech even though the zero-crossing cut removed the click.
   ``float32_to_wav_pcm16`` soft-limits above 0.9 so int16 never hard-clips.
2. **Inference never waits on the network.**  ``synthesize_stream`` runs
   synthesis on a worker thread that fills a bounded queue, so ONNX keeps
   generating while gRPC/Socket.IO drain the previous pack.  Yielding straight
   out of the inference loop serialized synthesis with transmission and pushed
   the effective real-time factor above 1.0, starving the client jitter buffer.

Default precision is int8 (fastest on CPU); use VIENEU_PRECISION=fp32 for
maximum vocoder quality — only do that when the host can still synthesize
faster than realtime (watch the ``rtf=`` field in the sentence-done log).
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from typing import Any, Generator

import numpy as np

from .piper import split_sentences
from ..text_normalization import normalize_mixed_language_text
from ..audio_processing import (
    DEFAULT_TARGET_PEAK,
    UtteranceGain,
    apply_edge_fade,
    find_zero_crossing_cut,
    float32_to_wav_pcm16,
    normalize_peak,
)
from infrastructure.settings import cfg

logger = logging.getLogger(__name__)

__all__ = [
    "VieNeuTTSEngine",
    "VieNeuTTSError",
    "apply_edge_fade",
    "find_zero_crossing_cut",
    "float32_to_wav_pcm16",
    "normalize_peak",
    "try_create_vieneu_engine",
]

DEFAULT_SAMPLE_RATE = 48_000
# Đoan Trang: Nữ · Bắc · Phong cách tự nhiên — warm, conversational, strong En–Vi code-switching.
DEFAULT_VOICE_VI = "Đoan Trang"
DEFAULT_STYLE_VI = "tu_nhien"
FALLBACK_VOICE = "Đoan Trang"

# Constants sourced from platform_settings at runtime via cfg.
# These module-level names are read once at class-instantiation; VieNeuTTSEngine
# reads live values from cfg directly in _infer_kwargs so hot-reloads take effect.
_SHORT_UTTERANCE_CHARS = 800
_TARGET_PEAK = DEFAULT_TARGET_PEAK

# True-stream pack targets — not exposed in admin UI (infrastructure tuning).
FIRST_CHUNK_SECONDS = 0.80
STREAM_CHUNK_SECONDS = 1.50
ZERO_CROSS_WINDOW_SECONDS = 0.050
# Pack 2 is capped at the audio already emitted (0.8s), then packs grow to
# STREAM_CHUNK_SECONDS. Pack n arrives at C_n*RTF while playback of the earlier
# packs ends at C_1*RTF + C_{n-1}; capping s_2 <= C_1 makes seam 2 safe for any
# RTF < 1 (a 1.5s pack 2 underran at RTF > 0.533).

# Bound on packs held between the synthesis worker and the gRPC writer. Large
# enough that network jitter never stalls ONNX, small enough to bound memory
# (64 packs x 1.5s x 48kHz x 2B is ~9MB worst case).
STREAM_QUEUE_MAX_PACKS = 64
# Shutdown budget for the synthesis worker when the consumer disappears.
_WORKER_JOIN_TIMEOUT_SECONDS = 5.0
_WORKER_DRAIN_POLL_SECONDS = 0.05
# Clamp for the frozen utterance gain so an unusually quiet lead pack cannot
# boost the whole utterance into distortion (or leave it inaudible).

# Historical private name retained for callers that imported it in tests.
_UtteranceGain = UtteranceGain


class VieNeuTTSError(Exception):
    """Raised when VieNeu engine init or synthesis fails."""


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
        self._backend = (backend or "onnx").lower()
        # Voice/style resolved live from cfg on each call; store override only.
        self._voice_vi_override = voice_vi
        self._style_vi_override = style_vi or style
        # Expose properties that warm-up code reads once at boot.
        self._voice_vi = voice_vi or cfg.get("tts.vieneu.voice_vi", DEFAULT_VOICE_VI)
        self._style_vi = (
            style_vi
            or style
            or cfg.get("tts.vieneu.style_vi", DEFAULT_STYLE_VI)
        )
        self._sample_rate = sample_rate or DEFAULT_SAMPLE_RATE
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
        silence_p = cfg.getfloat("tts.vieneu.silence_p", 0.20)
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
        emitted_samples = 0
        utterance_gain = _UtteranceGain(
            cfg.getfloat("tts.vieneu.target_peak", _TARGET_PEAK)
        )

        def encode(
            chunk: np.ndarray, *, fade_lead: bool, fade_trail: bool
        ) -> bytes:
            nonlocal emitted_samples
            emitted_samples += int(chunk.size)
            return float32_to_wav_pcm16(
                utterance_gain.apply(chunk, sample_rate),
                sample_rate,
                fade_lead=fade_lead,
                fade_trail=fade_trail,
                gain=1.0,
            )

        def next_need() -> int:
            if first_yield:
                return first_samples
            # Never send more than has already been emitted (ramp-up cadence).
            return min(chunk_samples, max(first_samples, emitted_samples))

        def emit_cut(need: int, *, fade_lead: bool, fade_trail: bool) -> bytes | None:
            nonlocal pending
            if pending.size < need:
                return None
            cut = find_zero_crossing_cut(pending, need, window)
            cut = max(1, min(cut, int(pending.size)))
            chunk = pending[:cut]
            pending = pending[cut:]
            return encode(chunk, fade_lead=fade_lead, fade_trail=fade_trail)

        def log_sentence_done() -> None:
            elapsed = time.perf_counter() - started
            audio_seconds = emitted_samples / float(sample_rate or 1)
            # rtf < 1.0 means synthesis outran playback. At rtf >= 1.0 the
            # client jitter buffer can only drain, so speech will stutter no
            # matter how it is packed — lower VIENEU_PRECISION or add CPU.
            logger.info(
                "[VieNeu-TTS] sentence done ms=%.0f audio_s=%.2f rtf=%.2f "
                "chars=%d wavs=%d voice=%s",
                elapsed * 1000.0,
                audio_seconds,
                (elapsed / audio_seconds) if audio_seconds > 0 else 0.0,
                len(text),
                wav_count,
                voice,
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
                    need = next_need()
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
                        need = next_need()
                if pending.size > 0:
                    tail = pending
                    pending = np.zeros(0, dtype=np.float32)
                    wav = encode(tail, fade_lead=first_yield, fade_trail=True)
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
                log_sentence_done()
                return

        # Fallback: blocking full-sentence infer. The whole utterance is known
        # here, so plain peak normalization is safe (no cross-pack seam).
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
        audio_f32 = np.asarray(audio, dtype=np.float32).reshape(-1)
        emitted_samples += int(audio_f32.size)
        wav = float32_to_wav_pcm16(
            audio_f32,
            sample_rate,
            fade_lead=True,
            fade_trail=True,
        )
        if wav:
            wav_count += 1
            logger.info(
                "[VieNeu-TTS] first_audio_ms=%.0f chars=%d voice=%s style=%s (blocking)",
                (time.perf_counter() - started) * 1000.0,
                len(text),
                voice,
                style,
            )
            yield wav
        log_sentence_done()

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
        speakable = [s.strip() for s in sentences if len(s.strip()) >= 2]
        if not speakable:
            return
        yield from self._pump_packs(speakable, voice, style, engine)

    def _pump_packs(
        self,
        sentences: list[str],
        voice: str,
        style: str,
        engine: Any,
    ) -> Generator[bytes, None, None]:
        """Synthesize on a worker thread; yield packs as the consumer drains.

        The consumer (gRPC writer) must never be on the critical path of ONNX
        inference. Yielding directly from the inference loop meant every socket
        write paused synthesis, inflating the effective real-time factor and
        starving the browser jitter buffer mid-sentence.
        """
        packs: queue.Queue[bytes | None] = queue.Queue(
            maxsize=STREAM_QUEUE_MAX_PACKS
        )
        failure: list[BaseException] = []
        stop = threading.Event()

        def produce() -> None:
            try:
                for sentence in sentences:
                    if stop.is_set():
                        break
                    with self._infer_lock:
                        for wav in self._stream_sentence_wavs(
                            sentence, voice, style, engine
                        ):
                            if stop.is_set():
                                return
                            packs.put(wav)
            except BaseException as exc:  # noqa: BLE001
                failure.append(exc)
            finally:
                packs.put(None)

        worker = threading.Thread(
            target=produce,
            name="vieneu-synth",
            daemon=True,
        )
        worker.start()
        try:
            while True:
                pack = packs.get()
                if pack is None:
                    break
                yield pack
        finally:
            # Consumer gone (barge-in / cancelled RPC). The worker may be parked
            # on a full queue *while holding _infer_lock*, so draining is what
            # actually lets it observe `stop` — without it every later utterance
            # would deadlock behind the abandoned lock.
            stop.set()
            deadline = time.monotonic() + _WORKER_JOIN_TIMEOUT_SECONDS
            while worker.is_alive() and time.monotonic() < deadline:
                try:
                    packs.get(timeout=_WORKER_DRAIN_POLL_SECONDS)
                except queue.Empty:
                    continue
            if worker.is_alive():
                logger.warning(
                    "[VieNeu-TTS] synthesis worker still running after %.1fs",
                    _WORKER_JOIN_TIMEOUT_SECONDS,
                )
        if failure:
            raise failure[0]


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
