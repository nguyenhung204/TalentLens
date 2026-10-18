"""TTS capacity controls: bounded synthesis concurrency + fixed-phrase cache.

Both are off by default (behaviour unchanged):

* ``TTS_MAX_CONCURRENCY`` (default 0 = unlimited) bounds how many utterances
  synthesize at the same instant. The slot is held only while the engine is
  producing the next chunk, never while the gRPC consumer drains it, so a slow
  client cannot pin a slot. ``iter_limited`` must wrap the engine generator on
  the thread that runs inference (VieNeu's worker, Piper's caller), never a
  queue-draining consumer — see ``VieNeuTTSEngine._pump_packs``.
* ``TTS_PHRASE_CACHE_MB`` (default 0 = off) caches the audio of *fixed*
  interviewer phrases (closing line, route fallback / redirect acks). Only text
  that exactly matches the fixed-phrase registry is cacheable — personalised
  greetings and questions (names, JD content) never match and are never stored.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
from collections import OrderedDict
from typing import Callable, Iterable, Iterator, TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")

# Closing line spoken by api-gateway (interviews/closing-phrase.ts, used by
# endSession) — identical to workflow-service closingSpoken. Kept in sync by
# hand; a drift only costs a cache miss, never wrong audio.
GATEWAY_CLOSING_PHRASES: tuple[str, ...] = (
    "Buổi phỏng vấn của chúng ta đến đây là kết thúc. "
    "Cảm ơn bạn rất nhiều vì đã dành thời gian và chia sẻ cởi mở hôm nay. "
    "Đội ngũ tuyển dụng sẽ xem xét các câu trả lời của bạn và liên hệ với bạn "
    "về bước tiếp theo. Chúc bạn một ngày tốt lành!",
    "That brings our interview to a close. "
    "Thank you sincerely for your time and for sharing so openly today. "
    "The hiring team will review your answers and contact you about the next "
    "step. Have a great day!",
)

_WS = re.compile(r"\s+")


def normalize_phrase(text: str) -> str:
    return _WS.sub(" ", (text or "").strip())


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        logger.warning("Invalid %s=%r; using %d", name, raw, default)
        return default


def default_fixed_phrases() -> frozenset[str]:
    """Registry of interviewer lines that never contain per-candidate data."""
    phrases: set[str] = {normalize_phrase(p) for p in GATEWAY_CLOSING_PHRASES}
    try:
        from interview.turn_routing import prompts

        for name in dir(prompts):
            if name.startswith("ROUTE_") and name.endswith("_SPOKEN"):
                table = getattr(prompts, name)
                if isinstance(table, dict):
                    phrases.update(
                        normalize_phrase(v) for v in table.values() if isinstance(v, str)
                    )
    except Exception as exc:  # noqa: BLE001
        logger.debug("Fixed TTS phrases from turn_routing unavailable: %s", exc)
    phrases.discard("")
    return frozenset(phrases)


class SynthesisLimiter:
    """BoundedSemaphore around each engine step; ``max_concurrency<=0`` = off."""

    def __init__(self, max_concurrency: int = 0) -> None:
        self.max_concurrency = max(0, int(max_concurrency))
        self._sem = (
            threading.BoundedSemaphore(self.max_concurrency)
            if self.max_concurrency > 0
            else None
        )

    @property
    def enabled(self) -> bool:
        return self._sem is not None

    def iter_limited(self, chunks: Iterable[T]) -> Iterator[T]:
        if self._sem is None:
            yield from chunks
            return
        iterator = iter(chunks)
        try:
            while True:
                with self._sem:
                    try:
                        item = next(iterator)
                    except StopIteration:
                        return
                yield item
        finally:
            close = getattr(iterator, "close", None)
            if callable(close):
                close()


class PhraseCache:
    """Byte-bounded LRU of synthesized chunk lists, keyed by sha256."""

    def __init__(
        self,
        max_bytes: int = 0,
        phrases: Callable[[], frozenset[str]] = default_fixed_phrases,
    ) -> None:
        self.max_bytes = max(0, int(max_bytes))
        self._phrases_factory = phrases
        self._phrases: frozenset[str] | None = None
        self._lock = threading.Lock()
        self._entries: OrderedDict[str, tuple[bytes, ...]] = OrderedDict()
        self._bytes = 0
        self.hits = 0
        self.misses = 0

    @property
    def enabled(self) -> bool:
        return self.max_bytes > 0

    def _fixed(self) -> frozenset[str]:
        if self._phrases is None:
            self._phrases = self._phrases_factory()
        return self._phrases

    def is_cacheable(self, text: str) -> bool:
        return self.enabled and normalize_phrase(text) in self._fixed()

    @staticmethod
    def key(provider: str, voice_id: str, style: str, text: str) -> str:
        raw = f"{provider}|{voice_id}|{style}|{normalize_phrase(text)}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def get(self, key: str) -> tuple[bytes, ...] | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                self.misses += 1
                return None
            self._entries.move_to_end(key)
            self.hits += 1
            return entry

    def put(self, key: str, chunks: Iterable[bytes]) -> None:
        data = tuple(bytes(c) for c in chunks)
        size = sum(len(c) for c in data)
        if not data or size > self.max_bytes:
            return
        with self._lock:
            previous = self._entries.pop(key, None)
            if previous is not None:
                self._bytes -= sum(len(c) for c in previous)
            self._entries[key] = data
            self._bytes += size
            while self._bytes > self.max_bytes and self._entries:
                _, evicted = self._entries.popitem(last=False)
                self._bytes -= sum(len(c) for c in evicted)

    @property
    def size_bytes(self) -> int:
        with self._lock:
            return self._bytes


def limiter_from_env() -> SynthesisLimiter:
    limiter = SynthesisLimiter(_env_int("TTS_MAX_CONCURRENCY", 0))
    if limiter.enabled:
        logger.info("TTS synthesis concurrency capped at %d", limiter.max_concurrency)
    return limiter


def phrase_cache_from_env() -> PhraseCache:
    mb = max(0, _env_int("TTS_PHRASE_CACHE_MB", 0))
    cache = PhraseCache(mb * 1024 * 1024)
    if cache.enabled:
        logger.info("TTS fixed-phrase cache enabled: %d MB", mb)
    return cache
