"""TTS_MAX_CONCURRENCY semaphore + fixed-phrase cache (both default off)."""

from __future__ import annotations

import threading
import time
from unittest.mock import MagicMock, patch

import pytest

from config_loader import cfg
import ai_service_pb2 as pb2
from audio.synthesis.capacity import (
    GATEWAY_CLOSING_PHRASES,
    PhraseCache,
    SynthesisLimiter,
    default_fixed_phrases,
)
from audio.synthesis.service import TTSService

CLOSING_EN = GATEWAY_CLOSING_PHRASES[1]


def _settings(monkeypatch, provider: str = "piper") -> None:
    values = {"tts.disabled": "false", "tts.provider": provider}
    monkeypatch.setattr(cfg, "get", lambda key, default="": values.get(key, default))


def _service(monkeypatch, piper: MagicMock, **env: str) -> TTSService:
    for name in ("TTS_MAX_CONCURRENCY", "TTS_PHRASE_CACHE_MB"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    _settings(monkeypatch)
    with patch.object(TTSService, "_try_init_piper", return_value=piper):
        return TTSService()


def _req(text: str, voice: str = "en") -> pb2.TTSRequest:
    return pb2.TTSRequest(text=text, voice_id=voice, session_id="s-1")


# --- limiter ----------------------------------------------------------------


def test_limiter_disabled_passes_through():
    limiter = SynthesisLimiter(0)
    assert limiter.enabled is False
    assert list(limiter.iter_limited(iter([1, 2, 3]))) == [1, 2, 3]


def test_limiter_bounds_parallel_synthesis():
    limiter = SynthesisLimiter(2)
    active = 0
    peak = 0
    lock = threading.Lock()

    def engine():
        nonlocal active, peak
        for _ in range(3):
            with lock:
                active += 1
                peak = max(peak, active)
            time.sleep(0.02)
            with lock:
                active -= 1
            yield b"x"

    threads = [
        threading.Thread(target=lambda: list(limiter.iter_limited(engine())))
        for _ in range(6)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert peak == 2


def test_limiter_releases_slot_while_consumer_holds_chunk():
    """A slow gRPC consumer must not pin a synthesis slot."""
    limiter = SynthesisLimiter(1)
    first = limiter.iter_limited(iter([b"a", b"b"]))
    assert next(first) == b"a"  # consumer now "busy" with chunk a
    other = list(limiter.iter_limited(iter([b"z"])))
    assert other == [b"z"]
    first.close()


def test_service_default_has_no_limit(monkeypatch):
    piper = MagicMock()
    piper.synthesize_stream.return_value = iter([b"A", b"B"])
    service = _service(monkeypatch, piper)
    assert service._limiter.enabled is False
    assert service._phrase_cache.enabled is False
    assert [c.data for c in service.generate(_req("Hello there"))] == [b"A", b"B"]


def test_service_reads_max_concurrency(monkeypatch):
    piper = MagicMock()
    service = _service(monkeypatch, piper, TTS_MAX_CONCURRENCY="3")
    assert service._limiter.max_concurrency == 3


# --- phrase cache -----------------------------------------------------------


def test_registry_contains_fixed_lines_only():
    phrases = default_fixed_phrases()
    assert CLOSING_EN in phrases
    assert "Thank you. Let's move on to the next question." in phrases
    assert not any("{" in p for p in phrases)


def test_gateway_closing_phrases_match_gateway_and_promise_no_timeline():
    from pathlib import Path

    gateway = (
        Path(__file__).resolve().parents[2]
        / "api-gateway" / "src" / "interviews" / "closing-phrase.ts"
    )
    if not gateway.exists():
        pytest.skip("api-gateway source not available")
    source = gateway.read_text(encoding="utf-8")
    for phrase in GATEWAY_CLOSING_PHRASES:
        assert f"'{phrase}'" in source
        lowered = phrase.lower()
        assert "soon" not in lowered and "sớm" not in lowered


def test_cache_lru_evicts_by_bytes():
    cache = PhraseCache(10, phrases=lambda: frozenset())
    cache.put("a", [b"12345"])
    cache.put("b", [b"12345"])
    cache.get("a")  # a is now most recent
    cache.put("c", [b"12345"])
    assert cache.get("b") is None
    assert cache.get("a") == (b"12345",)
    assert cache.size_bytes == 10
    cache.put("huge", [b"x" * 11])  # larger than the whole cache: skipped
    assert cache.get("huge") is None


def test_cache_key_separates_provider_voice_style():
    k = PhraseCache.key
    base = k("piper", "en", "default", "Hello")
    assert base == k("piper", "en", "default", "  Hello ")
    assert base != k("vieneu", "en", "default", "Hello")
    assert base != k("piper", "vi", "default", "Hello")
    assert base != k("piper", "en", "calm", "Hello")


def test_fixed_phrase_served_from_cache_second_time(monkeypatch):
    piper = MagicMock()
    piper.synthesize_stream.side_effect = lambda *a, **k: iter([b"C1", b"C2"])
    service = _service(monkeypatch, piper, TTS_PHRASE_CACHE_MB="1")

    first = [(c.data, c.sequence_number) for c in service.generate(_req(CLOSING_EN))]
    second = [(c.data, c.sequence_number) for c in service.generate(_req(CLOSING_EN))]

    assert first == second == [(b"C1", 0), (b"C2", 1)]
    assert piper.synthesize_stream.call_count == 1
    assert service._phrase_cache.hits == 1


def test_personalised_text_never_cached(monkeypatch):
    piper = MagicMock()
    piper.synthesize_stream.side_effect = lambda *a, **k: iter([b"G"])
    service = _service(monkeypatch, piper, TTS_PHRASE_CACHE_MB="1")
    greeting = "Hello Nguyen Van A, welcome to your interview."

    list(service.generate(_req(greeting)))
    list(service.generate(_req(greeting)))

    assert piper.synthesize_stream.call_count == 2
    assert service._phrase_cache.size_bytes == 0


def test_failed_synthesis_is_not_cached(monkeypatch):
    piper = MagicMock()

    def broken(*_a, **_k):
        yield b"partial"
        raise RuntimeError("engine crashed")

    piper.synthesize_stream.side_effect = broken
    service = _service(monkeypatch, piper, TTS_PHRASE_CACHE_MB="1")
    with pytest.raises(Exception):
        list(service.generate(_req(CLOSING_EN)))
    assert service._phrase_cache.size_bytes == 0


def test_cache_off_by_default_even_for_fixed_phrase(monkeypatch):
    piper = MagicMock()
    piper.synthesize_stream.side_effect = lambda *a, **k: iter([b"C"])
    service = _service(monkeypatch, piper)
    list(service.generate(_req(CLOSING_EN)))
    list(service.generate(_req(CLOSING_EN)))
    assert piper.synthesize_stream.call_count == 2


# --- limiter + VieNeu worker thread (no deadlock) ----------------------------

PACKS_PER_UTTERANCE = 12
STREAM_TIMEOUT_SECONDS = 10.0


def _vieneu_service(monkeypatch, max_concurrency: str) -> TTSService:
    from audio.synthesis.engines import vieneu as vieneu_module
    from audio.synthesis.engines.vieneu import VieNeuTTSEngine

    monkeypatch.setenv("TTS_MAX_CONCURRENCY", max_concurrency)
    monkeypatch.delenv("TTS_PHRASE_CACHE_MB", raising=False)
    _settings(monkeypatch, provider="vieneu")
    # Tiny hand-off queue so a slow consumer parks its worker on put().
    monkeypatch.setattr(vieneu_module, "STREAM_QUEUE_MAX_PACKS", 1)

    def fake_sentence(self, text, voice, style, engine):  # noqa: ARG001
        for index in range(PACKS_PER_UTTERANCE):
            time.sleep(0.002)  # an "engine step"
            yield f"{text[:1]}{index}".encode()

    monkeypatch.setattr(VieNeuTTSEngine, "_stream_sentence_wavs", fake_sentence)
    monkeypatch.setattr(VieNeuTTSEngine, "_ensure_known_voice", staticmethod(lambda e, v: v))
    vieneu = VieNeuTTSEngine(engine=MagicMock())

    def install(self):
        self._vieneu = vieneu

    with patch.object(TTSService, "_try_init_vieneu_lazy", install), patch.object(
        TTSService, "_try_init_piper", return_value=None
    ):
        return TTSService()


def test_two_vieneu_streams_with_one_slot_do_not_deadlock(monkeypatch):
    """Old code held the slot around the consumer's next(): consumer A (slot)
    waited for worker A, worker A for the infer lock held by worker B, worker B
    for its full queue, and consumer B for the slot."""
    service = _vieneu_service(monkeypatch, "1")
    results: dict[str, list[bytes]] = {}

    def consume(name: str, delay: float) -> None:
        out: list[bytes] = []
        for chunk in service.generate(_req(f"{name} xin chào bạn", voice="vi")):
            time.sleep(delay)  # slow gRPC writer
            out.append(chunk.data)
        results[name] = out

    threads = [
        threading.Thread(target=consume, args=("A", 0.001), daemon=True),
        threading.Thread(target=consume, args=("B", 0.004), daemon=True),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(STREAM_TIMEOUT_SECONDS)
    assert not any(t.is_alive() for t in threads), "TTS streams deadlocked"
    assert [len(results[n]) for n in ("A", "B")] == [PACKS_PER_UTTERANCE] * 2


def test_phrase_cache_key_uses_resolved_voice(monkeypatch):
    """A voice change behind the same hint must not replay the old voice."""
    piper = MagicMock()
    piper.synthesize_stream.side_effect = lambda *a, **k: iter([b"C"])
    piper.resolve_voice_id.return_value = "en_US-old"
    service = _service(monkeypatch, piper, TTS_PHRASE_CACHE_MB="1")

    list(service.generate(_req(CLOSING_EN, voice="en")))
    list(service.generate(_req(CLOSING_EN, voice="en-us")))  # same voice: hit
    assert piper.synthesize_stream.call_count == 1

    piper.resolve_voice_id.return_value = "en_US-new"  # admin hot-reload
    list(service.generate(_req(CLOSING_EN, voice="en")))
    assert piper.synthesize_stream.call_count == 2
