from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from interview.quote_align import align_quote_to_chapters


CHAPTERS = [
    {
        "question_index": 1,
        "sentence_index": 0,
        "start_ms": 1200,
        "end_ms": 2800,
        "sentence_text": "I used polymorphism via the strategy pattern.",
    },
    {
        "question_index": 3,
        "sentence_index": 0,
        "start_ms": 41000,
        "end_ms": 43000,
        "sentence_text": "REST is just JSON over HTTP for me.",
    },
]


def test_align_exactish_quote():
    start, end = align_quote_to_chapters(
        "I used polymorphism via the strategy pattern",
        CHAPTERS,
    )
    assert start == 1200
    assert end == 2800


def test_align_whisper_mangled_quote():
    start, end = align_quote_to_chapters(
        "I used polymorfism via the strategy patern",
        CHAPTERS,
    )
    assert start == 1200


def test_align_below_threshold_returns_none():
    start, end = align_quote_to_chapters("totally unrelated sentence here", CHAPTERS)
    assert start is None
    assert end is None


def test_align_empty_quote():
    assert align_quote_to_chapters("", CHAPTERS) == (None, None)
