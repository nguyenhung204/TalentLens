"""Unit tests for PiP-fallback chapter → question remapping."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.rich_media_worker import (
    _pip_duration_is_acceptable,
    _question_starts_from_chunk_durations,
    _remap_chapters_to_questions,
)


def test_remap_chapters_onto_question_windows():
    starts = {0: 0, 1: 10_000, 2: 40_000}
    chapters = [
        {
            "question_index": 0,
            "sentence_index": 0,
            "start_ms": 2_000,
            "end_ms": 5_000,
            "sentence_text": "greeting",
        },
        {
            "question_index": 0,
            "sentence_index": 1,
            "start_ms": 15_000,
            "end_ms": 18_000,
            "sentence_text": "q1 answer",
        },
        {
            "question_index": 0,
            "sentence_index": 2,
            "start_ms": 55_000,
            "end_ms": 60_000,
            "sentence_text": "q2 answer",
        },
    ]
    out = _remap_chapters_to_questions(chapters, starts)
    assert [c["question_index"] for c in out] == [0, 1, 2]
    assert [c["sentence_index"] for c in out] == [0, 0, 0]


def test_remap_empty_starts_keeps_indices():
    chapters = [
        {
            "question_index": 3,
            "sentence_index": 0,
            "start_ms": 0,
            "end_ms": 1_000,
            "sentence_text": "x",
        }
    ]
    out = _remap_chapters_to_questions(chapters, {})
    assert out[0]["question_index"] == 3


def test_question_starts_from_probed_chunk_durations():
    # Q0: 10s + 3.5s last chunk; Q1: 10s → Q1 starts at 13500 not 20000.
    starts = _question_starts_from_chunk_durations(
        [
            (0, 10_000),
            (0, 3_500),
            (1, 10_000),
        ]
    )
    assert starts == {0: 0, 1: 13_500}


def test_rejects_a_pip_output_that_lost_most_mediarecorder_chunks():
    # A historical failure produced ~30 seconds from 330 seconds of chunks.
    assert _pip_duration_is_acceptable(29_801, 330_000) is False


def test_accepts_small_final_timeslice_variance_in_pip_duration():
    assert _pip_duration_is_acceptable(243_133, 250_000) is True
