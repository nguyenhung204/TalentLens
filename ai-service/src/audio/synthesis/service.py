"""TTSService — Hybrid TTS: VI→VieNeu (bilingual code-switching), EN→Piper, VieNeu fail→Piper.

Priority:
1. If TTS_DISABLED=true → raise TTSDisabledError (UI should show text-first)
2. If TTS_PROVIDER=vieneu (default / hybrid):
   - voice_id vi* → VieNeu v3.3.0 (native En–Vi code-switching — tech terms like
     "React", "Node.js" inside Vietnamese sentences are pronounced correctly)
   - voice_id en* / default → Piper (native EN voice)
   - VieNeu error → Piper fallback
3. If TTS_PROVIDER=piper → Piper only
4. Else → raise TTSDisabledError
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING, Iterator

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from infrastructure.settings import cfg

from .capacity import (
    PhraseCache,
    SynthesisLimiter,
    limiter_from_env,
    phrase_cache_from_env,
)

if TYPE_CHECKING:
    from .engines.piper import PiperTTSEngine
    from .engines.vieneu import VieNeuTTSEngine

logger = logging.getLogger(__name__)

DEFAULT_SAMPLE_RATE = 24000
DEFAULT_CHANNELS = 1
DEFAULT_BITS_PER_SAMPLE = 16
DEFAULT_CHUNK_SIZE = 4096
# Piper voices have no style axis; one fixed style keeps phrase-cache keys uniform.
PIPER_STYLE = "default"


class TTSError(Exception):
    """Raised when TTS synthesis fails."""

    def __init__(self, message: str, session_id: str = "") -> None:
        super().__init__(message)
        self.session_id = session_id


class TTSDisabledError(TTSError):
    """Raised when TTS is intentionally disabled or unavailable."""


@dataclass
class TTSConfig:
    sample_rate: int = DEFAULT_SAMPLE_RATE
    channels: int = DEFAULT_CHANNELS
    bits_per_sample: int = DEFAULT_BITS_PER_SAMPLE
    chunk_size: int = DEFAULT_CHUNK_SIZE
    default_voice_id: str = "en"


def _tts_disabled() -> bool:
    return cfg.getbool("tts.disabled", False)


def _tts_provider() -> str:
    raw = cfg.get("tts.provider", "vieneu").strip().lower() or "vieneu"
    if raw in ("edge", "edge-tts", "kokoro", "hybrid"):
        if raw != "hybrid":
            logger.warning("TTS_PROVIDER=%s is retired; using vieneu (hybrid)", raw)
        return "vieneu"
    return raw


def _log_tts_provider_info() -> None:
    """Log ONNX Runtime provider availability for TTS engines."""
    try:
        import onnxruntime as ort
        providers = ort.get_available_providers()
        logger.info("ONNX Runtime available providers: %s", providers)

        # Log which provider will be used for TTS
        if "CUDAExecutionProvider" in providers:
            logger.info("ONNX Runtime GPU provider (CUDA) available")
        else:
            logger.info("ONNX Runtime CPU provider fallback (no CUDA)")
    except ImportError:
        logger.warning("ONNX Runtime not installed - TTS may be unavailable")
    except Exception as exc:  # noqa: BLE001
        logger.debug("ONNX Runtime provider check failed: %s", exc)


def _is_vietnamese_voice(voice_id: str) -> bool:
    hint = (voice_id or "").strip().lower()
    return hint in ("vi", "vi-vn", "vietnamese") or hint.startswith("vi-")


class TTSService:
    """Hybrid Text-to-Speech: VieNeu (VI, bilingual code-switching) + Piper (EN), with Piper fallback."""

    def __init__(
        self,
        config: TTSConfig | None = None,
        *,
        skip_warmup: bool = True,
    ) -> None:
        self._config = config or TTSConfig()
        self._disabled = _tts_disabled()
        self._provider = _tts_provider()
        self._vieneu: VieNeuTTSEngine | None = None
        self._piper: PiperTTSEngine | None = None
        # Capacity knobs (both off unless TTS_MAX_CONCURRENCY / TTS_PHRASE_CACHE_MB).
        self._limiter: SynthesisLimiter = limiter_from_env()
        self._phrase_cache: PhraseCache = phrase_cache_from_env()

        # Log ONNX Runtime provider availability before attempting engine init
        _log_tts_provider_info()

        if self._disabled:
            logger.warning("TTS_DISABLED=true — GenerateTTS will fail closed")
            return

        if self._provider == "vieneu":
            # Hybrid: VieNeu for VI (handles En tech terms via code-switching),
            # Piper for EN, Piper as fallback when VieNeu fails.
            self._try_init_vieneu_lazy()
            self._piper = self._try_init_piper()
            if not skip_warmup and self._vieneu is not None:
                try:
                    self._vieneu.bootstrap_warmup()
                except Exception as exc:  # noqa: BLE001
                    logger.critical(
                        "VieNeu-TTS warm-up failed (%s) — VI will use Piper",
                        exc,
                        exc_info=True,
                    )
                    self._vieneu = None
            if self._vieneu is not None and (
                skip_warmup or self._vieneu.warmed
            ):
                logger.info(
                    "TTS hybrid: VieNeu v3.3.0 ready (warmed=%s, bilingual VI) + Piper=%s",
                    self._vieneu.warmed,
                    self._piper is not None,
                )
            elif self._piper is not None:
                logger.warning(
                    "VieNeu unavailable — hybrid degrades to Piper-only"
                )
            else:
                logger.warning(
                    "VieNeu and Piper unavailable — GenerateTTS will fail closed"
                )
        elif self._provider == "piper":
            self._piper = self._try_init_piper()
            if self._piper is not None:
                logger.info("TTS_PROVIDER=piper — using PiperTTSEngine")
            else:
                logger.warning(
                    "TTS_PROVIDER=piper failed — GenerateTTS will fail closed"
                )
        else:
            logger.warning(
                "Unknown TTS_PROVIDER=%s — expected vieneu|piper; fail closed",
                self._provider,
            )

    def _flip_to_piper(self, reason: str) -> None:
        """Drop VieNeu and ensure Piper is available (full degrade)."""
        logger.critical(reason)
        self._vieneu = None
        if self._piper is None:
            self._piper = self._try_init_piper()
        if self._piper is not None:
            logger.warning("TTS fallback active: PiperTTSEngine (all languages)")
        else:
            logger.warning(
                "VieNeu/Piper unavailable — GenerateTTS will fail closed"
            )

    def bootstrap_warmup(self) -> None:
        """Eager warm-up when constructed with skip_warmup=True."""
        if self._disabled:
            return
        if self._provider == "vieneu":
            if self._vieneu is not None and not self._vieneu.warmed:
                try:
                    self._vieneu.bootstrap_warmup()
                except Exception as exc:  # noqa: BLE001
                    logger.critical(
                        "VieNeu-TTS warm-up failed (%s) — VI falls back to Piper",
                        exc,
                        exc_info=True,
                    )
                    self._vieneu = None
            elif self._vieneu is None:
                self._vieneu = self._try_init_vieneu_with_warmup()
            if self._piper is None:
                self._piper = self._try_init_piper()
        if self._piper is not None:
            try:
                self._piper.preload(("en", "vi"))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Piper preload skipped: %s", exc)

    @staticmethod
    def _try_init_piper() -> PiperTTSEngine | None:
        try:
            from .engines.piper import PiperTTSEngine
        except ImportError as exc:
            logger.warning("piper_tts module unavailable: %s", exc)
            return None

        try:
            import piper  # noqa: F401  # type: ignore[import-untyped]
        except ImportError as exc:
            logger.warning("piper-tts package not installed: %s", exc)
            return None

        try:
            return PiperTTSEngine()
        except Exception as exc:  # noqa: BLE001
            logger.warning("PiperTTSEngine init failed: %s", exc)
            return None

    @staticmethod
    def _try_init_vieneu_with_warmup() -> VieNeuTTSEngine | None:
        try:
            from .engines.vieneu import try_create_vieneu_engine
        except ImportError as exc:
            logger.critical("vieneu_tts module unavailable: %s", exc)
            return None
        return try_create_vieneu_engine()

    def _try_init_vieneu_lazy(self) -> None:
        try:
            from .engines.vieneu import VieNeuTTSEngine
        except ImportError as exc:
            logger.warning("vieneu_tts module unavailable: %s", exc)
            self._vieneu = None
            return
        try:
            self._vieneu = VieNeuTTSEngine()
        except Exception as exc:  # noqa: BLE001
            logger.warning("VieNeuTTSEngine lazy init failed: %s", exc)
            self._vieneu = None

    @property
    def is_available(self) -> bool:
        if self._disabled:
            return False
        return self._vieneu is not None or self._piper is not None

    @property
    def provider(self) -> str:
        """Active mode: hybrid | vieneu | piper | disabled | unavailable."""
        if self._disabled:
            return "disabled"
        if self._vieneu is not None and self._piper is not None:
            return "hybrid"
        if self._vieneu is not None:
            return "vieneu"
        if self._piper is not None:
            return "piper"
        return "unavailable"

    @property
    def config(self) -> TTSConfig:
        return self._config

    def generate(self, request: pb2.TTSRequest) -> Iterator[pb2.AudioChunk]:
        text = request.text
        voice_id = request.voice_id or self._config.default_voice_id
        session_id = request.session_id

        if not text or not text.strip():
            logger.warning(f"Empty text received for TTS: session_id={session_id}")
            return

        if self._disabled:
            raise TTSDisabledError(
                "TTS is disabled or unavailable. Use text-first UI fallback.",
                session_id=session_id,
            )

        use_vi = _is_vietnamese_voice(voice_id)
        route = "vieneu" if use_vi and self._vieneu is not None else "piper"
        # Only fixed interviewer phrases are cacheable (never personalised text).
        cache_text = text if self._phrase_cache.is_cacheable(text) else None
        if cache_text is not None:
            cached = self._phrase_cache.get(self._phrase_key(route, voice_id, cache_text))
            if cached is not None:
                logger.info(
                    "[Hybrid-TTS] fixed-phrase cache hit route=%s session_id=%s",
                    route,
                    session_id,
                )
                for sequence_number, wav in enumerate(cached):
                    yield pb2.AudioChunk(
                        data=wav,
                        session_id=session_id,
                        sequence_number=sequence_number,
                        is_final=False,
                    )
                return

        # Normalize mixed-language text for VI sessions: VieNeu v3.3.0 code-switches
        # En tech terms (React, Node.js, etc.) automatically via sea-g2p.
        if use_vi:
            from .text_normalization import normalize_mixed_language_text

            text = normalize_mixed_language_text(text)

        logger.info(
            "[Hybrid-TTS] route=%s lang=%s session_id=%s voice_id=%s "
            "provider=%s text_length=%d",
            route,
            "vi" if use_vi else "en",
            session_id,
            voice_id,
            self.provider,
            len(text),
        )

        if use_vi and self._vieneu is not None:
            emitted = 0
            try:
                for chunk in self._generate_with_vieneu(
                    text, voice_id, session_id, cache_text
                ):
                    emitted += 1
                    yield chunk
                return
            except Exception as exc:  # noqa: BLE001
                if emitted:
                    # The client already played part of the utterance; a Piper
                    # re-synthesis would restart the whole text at sequence 0
                    # and the candidate would hear it twice. End the stream with
                    # an error instead (the UI keeps the full question text).
                    logger.error(
                        "[Hybrid-TTS] VieNeu failed after %d chunk(s) (%s); "
                        "ending stream without Piper re-synthesis",
                        emitted,
                        exc,
                        exc_info=True,
                    )
                    raise TTSError(
                        f"VieNeu synthesis failed mid-stream after {emitted} chunk(s): {exc}",
                        session_id=session_id,
                    ) from exc
                logger.error(
                    "[Hybrid-TTS] VieNeu failed (%s). Fallback to Piper!",
                    exc,
                    exc_info=True,
                )
                if self._piper is None:
                    raise TTSError(
                        f"VieNeu synthesis failed and no fallback: {exc}",
                        session_id=session_id,
                    ) from exc

        if self._piper is not None:
            try:
                yield from self._generate_with_piper(
                    text, voice_id, session_id, cache_text
                )
                return
            except Exception as exc:  # noqa: BLE001
                raise TTSError(
                    f"Piper synthesis failed: {exc}",
                    session_id=session_id,
                ) from exc

        raise TTSDisabledError(
            "TTS is disabled or unavailable. Use text-first UI fallback.",
            session_id=session_id,
        )

    def _generate_with_vieneu(
        self,
        text: str,
        voice_id: str,
        session_id: str,
        cache_text: str | None = None,
    ) -> Iterator[pb2.AudioChunk]:
        """Yield mini-WAV / sentence WAV chunks from VieNeu."""
        assert self._vieneu is not None
        # VieNeu synthesizes on its own worker thread: the slot is taken there.
        yield from self._emit(
            "vieneu",
            self._vieneu.synthesize_stream(text, voice_hint=voice_id, limiter=self._limiter),
            voice_id,
            session_id,
            cache_text,
        )

    def _generate_with_piper(
        self,
        text: str,
        voice_id: str,
        session_id: str,
        cache_text: str | None = None,
    ) -> Iterator[pb2.AudioChunk]:
        """Yield each sentence WAV as soon as Piper finishes it."""
        assert self._piper is not None
        # Piper synthesizes inside next() on this thread: bound that step.
        yield from self._emit(
            "piper",
            self._limiter.iter_limited(self._piper.synthesize_stream(text, voice_hint=voice_id)),
            voice_id,
            session_id,
            cache_text,
        )

    def _emit(
        self,
        engine: str,
        wavs: Iterator[bytes],
        voice_id: str,
        session_id: str,
        cache_text: str | None,
    ) -> Iterator[pb2.AudioChunk]:
        """Chunk stream (already capacity-bounded); stores complete fixed phrases."""
        collected: list[bytes] | None = [] if cache_text is not None else None
        for sequence_number, wav in enumerate(wavs):
            if collected is not None:
                collected.append(wav)
            yield pb2.AudioChunk(
                data=wav,
                session_id=session_id,
                sequence_number=sequence_number,
                is_final=False,
            )
        # Reached only when the engine finished cleanly (errors propagate first).
        if collected and cache_text is not None:
            self._phrase_cache.put(self._phrase_key(engine, voice_id, cache_text), collected)

    def _phrase_key(self, engine: str, voice_id: str, text: str) -> str:
        """Cache key on the voice/style the engine will really use.

        The request hint ("vi", "en") maps to an admin-configurable voice; a
        key on the hint served the old voice after a hot-reload.
        """
        voice, style = voice_id, PIPER_STYLE
        if engine == "vieneu" and self._vieneu is not None:
            voice = self._vieneu.resolve_voice(voice_id)
            style = self._vieneu.resolve_style(voice_id)
        elif engine == "piper" and self._piper is not None:
            voice = self._piper.resolve_voice_id(voice_id)
        return self._phrase_cache.key(engine, str(voice), str(style), text)

    def shutdown(self) -> None:
        self._vieneu = None
        self._piper = None
        logger.info("TTSService shut down")
