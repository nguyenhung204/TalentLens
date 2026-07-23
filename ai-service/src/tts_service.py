"""TTSService - Text-to-Speech with Piper (opt-in) or Edge TTS fallback.

Priority:
1. If TTS_DISABLED=true → raise TTSDisabledError (UI should show text-first)
2. If TTS_PROVIDER=piper and Piper is usable → synthesize one WAV per sentence
3. Else if edge-tts available → sentence-pipeline + stream audio bytes as produced
4. Else → raise TTSDisabledError (no silent stub pretending to be production audio)

First-byte latency: never wait for the full paragraph (or full WAV) before
yielding. Split on sentence boundaries, synthesize sentence 1 immediately,
stream its audio chunks to gRPC while later sentences continue.
"""

from __future__ import annotations

import asyncio
import logging
import os
import queue
import threading
from dataclasses import dataclass
from typing import TYPE_CHECKING, Iterator

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from piper_tts import split_sentences

if TYPE_CHECKING:
    from piper_tts import PiperTTSEngine

logger = logging.getLogger(__name__)

DEFAULT_SAMPLE_RATE = 24000
DEFAULT_CHANNELS = 1
DEFAULT_BITS_PER_SAMPLE = 16
DEFAULT_CHUNK_SIZE = 4096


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
    default_voice_id: str = "en-US-JennyNeural"


def _env_tts_disabled() -> bool:
    return os.getenv("TTS_DISABLED", "false").lower() in ("1", "true", "yes")


def _env_tts_provider() -> str:
    return os.getenv("TTS_PROVIDER", "edge").strip().lower() or "edge"


def _resolve_edge_voice(voice_id: str) -> str:
    if voice_id in ("default", "en", ""):
        return "en-US-JennyNeural"
    if voice_id in ("vi", "vi-VN"):
        return "vi-VN-HoaiMyNeural"
    return voice_id


def _tts_sentences(text: str) -> list[str]:
    sentences = split_sentences(text.strip())
    return sentences if sentences else [text.strip()]


class TTSService:
    """Text-to-Speech service with Piper (opt-in) or Edge TTS."""

    def __init__(self, config: TTSConfig | None = None) -> None:
        self._config = config or TTSConfig()
        self._disabled = _env_tts_disabled()
        self._provider = _env_tts_provider()
        self._piper: PiperTTSEngine | None = None
        self._edge_available = False if self._disabled else self._check_edge_tts()

        if self._disabled:
            logger.warning("TTS_DISABLED=true — GenerateTTS will fail closed")
            return

        if self._provider == "piper":
            self._piper = self._try_init_piper()
            if self._piper is not None:
                logger.info("TTS_PROVIDER=piper — using PiperTTSEngine")
            elif self._edge_available:
                logger.warning(
                    "TTS_PROVIDER=piper but Piper init failed — falling back to edge-tts"
                )
            else:
                logger.warning(
                    "TTS_PROVIDER=piper failed and edge-tts unavailable — "
                    "GenerateTTS will fail closed"
                )
        elif self._edge_available:
            logger.info("Edge TTS available — using sentence-pipeline streaming")
        else:
            logger.warning(
                "No TTS provider available — set TTS_DISABLED=true or install edge-tts"
            )

    @staticmethod
    def _check_edge_tts() -> bool:
        try:
            import edge_tts  # noqa: F401

            return True
        except ImportError:
            return False

    @staticmethod
    def _try_init_piper() -> PiperTTSEngine | None:
        try:
            from piper_tts import PiperTTSEngine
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

    @property
    def is_available(self) -> bool:
        if self._disabled:
            return False
        return self._piper is not None or self._edge_available

    @property
    def provider(self) -> str:
        """Active provider name: piper | edge | disabled | unavailable."""
        if self._disabled:
            return "disabled"
        if self._piper is not None:
            return "piper"
        if self._edge_available:
            return "edge"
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

        logger.info(
            f"GenerateTTS: session_id={session_id}, voice_id={voice_id}, "
            f"provider={self.provider}, text_length={len(text)}"
        )

        if self._piper is not None:
            try:
                yield from self._generate_with_piper(text, voice_id, session_id)
                return
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Piper synthesis failed (%s) — falling back to edge-tts",
                    exc,
                )
                if not self._edge_available:
                    raise TTSError(
                        f"Piper synthesis failed and edge-tts unavailable: {exc}",
                        session_id=session_id,
                    ) from exc

        if not self._edge_available:
            raise TTSDisabledError(
                "TTS is disabled or unavailable. Use text-first UI fallback.",
                session_id=session_id,
            )

        try:
            yield from self._generate_with_edge(text, voice_id, session_id)
        except TTSError:
            raise
        except Exception as e:
            logger.error(f"TTS generation failed: {e}", exc_info=True)
            raise TTSError(f"TTS synthesis failed: {e}", session_id=session_id) from e

    def _generate_with_piper(
        self, text: str, voice_id: str, session_id: str
    ) -> Iterator[pb2.AudioChunk]:
        """Yield each sentence WAV as soon as Piper finishes it (no full-list wait)."""
        assert self._piper is not None
        for sequence_number, wav in enumerate(
            self._piper.synthesize_stream(text, voice_hint=voice_id)
        ):
            yield pb2.AudioChunk(
                data=wav,
                session_id=session_id,
                sequence_number=sequence_number,
                # FE queues each WAV via decodeAudioData; is_final is advisory.
                is_final=False,
            )

    def _generate_with_edge(
        self, text: str, voice_id: str, session_id: str
    ) -> Iterator[pb2.AudioChunk]:
        """Sentence pipeline for low time-to-first-audio.

        The browser player calls ``decodeAudioData`` on each WS chunk, so every
        yielded payload must be a complete audio container (full sentence MP3).
        We synthesize sentence 1 first and yield it immediately; later sentences
        synthesize while the client already plays the opening clause.
        """
        import edge_tts

        voice = _resolve_edge_voice(voice_id)
        sentences = _tts_sentences(text)
        logger.info(
            "Edge TTS pipeline: session_id=%s sentences=%d voice=%s",
            session_id,
            len(sentences),
            voice,
        )

        # (kind, seq, payload) — kind is "audio" | "error"
        out_q: queue.Queue[tuple[str, int, bytes] | None] = queue.Queue(maxsize=8)

        def worker() -> None:
            async def run() -> None:
                for seq, sentence in enumerate(sentences):
                    communicate = edge_tts.Communicate(sentence, voice)
                    parts: list[bytes] = []
                    async for chunk in communicate.stream():
                        if chunk.get("type") == "audio" and chunk.get("data"):
                            parts.append(chunk["data"])
                    audio = b"".join(parts)
                    if audio:
                        out_q.put(("audio", seq, audio))
                out_q.put(None)

            try:
                asyncio.run(run())
            except Exception as exc:  # noqa: BLE001
                out_q.put(("error", 0, str(exc).encode("utf-8", errors="replace")))
                out_q.put(None)

        thread = threading.Thread(
            target=worker,
            name=f"edge-tts-{session_id[:12] or 'anon'}",
            daemon=True,
        )
        thread.start()

        expected = len(sentences)
        while True:
            item = out_q.get()
            if item is None:
                break
            kind, seq, payload = item
            if kind == "error":
                raise TTSError(
                    f"Edge TTS synthesis failed: "
                    f"{payload.decode('utf-8', errors='replace')}",
                    session_id=session_id,
                )
            # Yield immediately — do not buffer behind the next sentence.
            yield pb2.AudioChunk(
                data=payload,
                session_id=session_id,
                sequence_number=seq,
                is_final=seq >= expected - 1,
            )
        thread.join(timeout=30.0)

    def shutdown(self) -> None:
        self._piper = None
        logger.info("TTSService shut down")
