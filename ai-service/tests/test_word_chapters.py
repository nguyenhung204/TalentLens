"""Unit tests for word → sentence chapter grouping + timeline offsets."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.word_chapters import (
    compute_question_timeline_offsets,
    extract_words_from_segments,
    is_noise_chapter_text,
    words_to_sentences,
)


class _Seg:
    def __init__(self, text: str, t0: int, t1: int) -> None:
        self.text = text
        self.t0 = t0
        self.t1 = t1


def test_extract_words_from_max_len_segments():
    segs = [
        _Seg("Hello", 0, 50),
        _Seg("world.", 50, 120),
        _Seg("Next", 200, 260),
    ]
    words = extract_words_from_segments(segs)
    assert len(words) == 3
    assert words[0]["word"] == "Hello"
    assert abs(words[0]["start"] - 0.0) < 1e-6
    assert abs(words[1]["end"] - 1.2) < 1e-6


def test_extract_words_prefers_t0_t1_on_mapped_segments():
    """WhisperSegment preserves t0/t1 — prefer centiseconds over diluted split."""
    segs = [
        _Seg("Hello world", 0, 100),
    ]
    # Without nested tokens, multi-word text is split evenly across span.
    words = extract_words_from_segments(segs)
    assert len(words) == 2
    assert words[0]["word"] == "Hello"
    assert abs(words[0]["start"] - 0.0) < 1e-6
    assert abs(words[1]["end"] - 1.0) < 1e-6


def test_words_to_sentences_by_punct_and_pause():
    words = [
        {"word": "Hello", "start": 0.0, "end": 0.3},
        {"word": "world.", "start": 0.35, "end": 0.8},
        {"word": "Next", "start": 1.5, "end": 1.8},
        {"word": "line", "start": 1.85, "end": 2.1},
    ]
    sents = words_to_sentences(words, pause_break_ms=450)
    assert len(sents) == 2
    assert "Hello world." in sents[0]["sentence_text"]
    assert sents[0]["start_ms"] == 0
    assert "Next line" in sents[1]["sentence_text"]


def test_timeline_offsets_prefer_media_start_ms():
    offsets = compute_question_timeline_offsets(
        [0, 1, 2],
        media_start_by_q={0: 0, 1: 45_000, 2: 90_000},
        wav_duration_by_q={0: 10_000, 1: 12_000, 2: 8_000},
    )
    assert offsets[0] == 0
    assert offsets[1] == 45_000
    assert offsets[2] == 90_000


def test_timeline_offsets_fallback_cumulative_wav():
    offsets = compute_question_timeline_offsets(
        [0, 1, 2],
        media_start_by_q={},
        wav_duration_by_q={0: 10_000, 1: 5_000, 2: 8_000},
    )
    assert offsets[0] == 0
    assert offsets[1] == 10_000
    assert offsets[2] == 15_000


def test_timeline_offsets_mixed_media_and_wav_fallback():
    offsets = compute_question_timeline_offsets(
        [0, 1, 2],
        media_start_by_q={0: 1000},
        wav_duration_by_q={0: 4_000, 1: 3_000, 2: 2_000},
    )
    assert offsets[0] == 1000
    # q1 has no media start → cumulative after q0 end
    assert offsets[1] == 5000  # max(1000+4000, ...)
    assert offsets[2] == 8000


def test_ensure_pcm_wav_passthrough_valid_wav(tmp_path: Path) -> None:
    import wave

    from audit.word_chapters import ensure_pcm_wav_16k

    src = tmp_path / "ok.wav"
    with wave.open(str(src), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x01" * 1600)
    out = ensure_pcm_wav_16k(src, tmp_path / "out.wav")
    assert out.is_file()
    with wave.open(str(out), "rb") as wf:
        assert wf.getframerate() == 16000


def test_is_noise_chapter_text_filters_wrappers_and_tags():
    assert is_noise_chapter_text("(crickets chirping)") is True
    assert is_noise_chapter_text("[Silence]") is True
    assert is_noise_chapter_text("crickets") is True
    assert is_noise_chapter_text("I led a team of five engineers.") is False
    # Substring must not false-positive real speech.
    assert is_noise_chapter_text("I studied music theory briefly.") is False
    assert is_noise_chapter_text("We waited in silence before the demo.") is False


def test_scrub_strips_leading_cricket_wrapper():
    from audit.word_chapters import scrub_chapter_noise_wrappers

    out = scrub_chapter_noise_wrappers(
        "(crickets chirping) I am Winlach Ho, I am studying."
    )
    assert out.startswith("I am Winlach")
    assert "crickets" not in out.casefold()


def test_offline_answer_pass_uses_full_decode_without_prompt(monkeypatch, tmp_path: Path):
    from audit.rich_media import chapters

    class Segment:
        text = "Tôi xây dựng API bằng NestJS."

    class Backend:
        kwargs: dict = {}

        def transcribe(self, _audio, **kwargs):
            self.kwargs = kwargs
            return [Segment()], object()

    backend = Backend()
    monkeypatch.setattr(chapters, "get_offline_whisper_backend", lambda: backend)
    monkeypatch.setattr(chapters, "load_wav_f32_mono_16k", lambda _path: np.ones(1))

    assert chapters.transcribe_answer_text_offline(tmp_path / "answer.wav", language="vi") == Segment.text
    assert backend.kwargs == {"language": "vi", "beam_size": 5}
