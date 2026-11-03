"""Golden (characterization) tests for interview.context_budget public helpers.

Expected values were captured from the implementation before it was split into a
package; they pin behaviour and the legacy ``interview.context_budget`` import path.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import pytest

from interview import context_budget as cb
from interview.context_budget import (
    build_covered_topics_hint,
    build_keyword_context,
    clamp_spoken_text,
    enforce_single_question,
    estimate_prompt_tokens,
    extract_expected_concepts,
    format_history_block,
    keywords_from_cv_json,
    merge_compressed_summary,
    overlap_score,
    prepare_spoken_turn,
    question_overlap_against_history,
    scrub_ungrounded_proper_nouns,
    turn_count_bucket,
)

VI_PROBE = "Bạn có thể chia sẻ thêm một chút được không?"
EN_PROBE = "Could you tell me a bit more about that?"


def test_prepare_spoken_turn_golden():
    long_text = (
        "Great. Tell me about Redis, Kafka, and Docker in your last project when you "
        "scaled it? And why did you pick it? Also how about tests across the whole team and company?"
    )
    assert prepare_spoken_turn(long_text, allowlist_sources=["Redis Kafka Docker"], language="en") == (
        "Great. Tell me about Redis, Kafka, and Docker in your last project when you scaled it?"
    )
    assert (
        prepare_spoken_turn(
            "Bạn từng làm ở Công Ty Ma Quái chưa? Và sao?", allowlist_sources=["cv"], language="vi"
        )
        == VI_PROBE
    )
    assert (
        prepare_spoken_turn(
            "Did you study at Harvard University Press? ok",
            allowlist_sources=["Harvard University Press"],
            language="en",
        )
        == "Did you study at Harvard University Press? ok"
    )


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Hello there? Then what?", "Hello there?"),
        ("You said 'what is a queue? Fine. And why?", "You said 'what is a queue? Fine. And why?"),
        ("Một câu？ Hai câu？", "Một câu?"),
        ("No question here.", "No question here."),
        ("", ""),
        ("A? B? C?", "A?"),
    ],
)
def test_enforce_single_question_golden(text, expected):
    assert enforce_single_question(text) == expected


@pytest.mark.parametrize(
    "rubric,expected",
    [
        (
            "- Redis (cache); Kafka, Docker\n- e.g. Postgres, the index",
            ["Redis", "cache", "Kafka", "Docker", "e.g. Postgres", "the index"],
        ),
        (
            "**Idempotency** (idem); retry, backoff | circuit breaker",
            ["Idempotency", "idem", "retry", "backoff", "circuit breaker"],
        ),
        ("", []),
        ("1) a\n2. Load balancing (LB), sharding", ["Load balancing", "LB", "sharding"]),
    ],
)
def test_extract_expected_concepts_golden(rubric, expected):
    assert extract_expected_concepts(rubric) == expected


def test_extract_expected_concepts_max():
    assert extract_expected_concepts("a,b,c,d,e,f,g,h,i,jj,kk,ll,mm", max_concepts=3) == ["jj", "kk", "ll"]


def test_scrub_ungrounded_proper_nouns_golden():
    assert (
        scrub_ungrounded_proper_nouns("I think Acme Corp Ltd is great", allowlist_sources=["Acme"], language="en")
        == EN_PROBE
    )
    assert (
        scrub_ungrounded_proper_nouns(
            "I think Acme Corp is great", allowlist_sources=["Acme Corp"], language="vi"
        )
        == "I think Acme Corp is great"
    )
    assert scrub_ungrounded_proper_nouns("Talk about Foo Bar Baz", allowlist_sources=[], language="vi") == VI_PROBE


def test_clamp_spoken_text_golden():
    assert clamp_spoken_text("One two three. Four five six seven. " + "w " * 40, 8) == (
        "One two three. Four five six seven."
    )
    assert clamp_spoken_text("w " * 50, 5) == "w w w w w…"


def test_overlap_golden():
    assert overlap_score("tell me about redis caching", "explain redis caching strategies to me") == pytest.approx(
        0.20625000000000002
    )
    assert (
        question_overlap_against_history(
            "tell me about redis caching",
            recent_turns=[{"role": "assistant", "text": "tell me about redis caching"}],
        )
        == 1.0
    )


def test_summary_keywords_history_golden():
    assert merge_compressed_summary(
        "old", [{"role": "assistant", "text": "Q one"}, {"role": "user", "text": "x" * 100}]
    ) == "old Q: Q one | A: " + "x" * 77 + "…"
    assert (
        build_keyword_context(
            "Senior Python Engineer needs Docker and Kafka",
            {"skills": ["Go", "SQL"], "experience": ["Acme, dev"]},
        )
        == "Senior, Python, Engineer, needs, Docker, and, Kafka, Go, SQL, Acme, dev"
    )
    assert keywords_from_cv_json('{"skills":["a","b"]}') == "a, b"
    assert keywords_from_cv_json("") == "(not specified)"
    assert (
        format_history_block(
            [{"role": "a", "text": "x"}, {"role": "b", "text": "y"}], compressed_summary="sum"
        )
        == "Earlier summary: sum\n\nRecent conversation:\na: x\nb: y"
    )
    assert (
        build_covered_topics_hint(
            [
                {"role": "assistant", "text": "q1"},
                {"role": "user", "text": "a"},
                {"role": "ai", "text": "q2"},
            ]
        )
        == "q1 | q2"
    )


def test_token_and_bucket_golden():
    assert estimate_prompt_tokens("abcdefgh", "", "ab") == 3
    assert [turn_count_bucket(n) for n in (5, 12, 13)] == ["short", "mid", "long"]


def test_duplicate_guard_metrics_and_auto_rollback(monkeypatch):
    cb.reset_duplicate_metrics_for_tests()
    monkeypatch.setenv("DUPLICATE_GUARD_AUTO_ROLLBACK", "true")
    monkeypatch.delenv("DUPLICATE_QUESTION_GUARD_ENABLED", raising=False)
    clock = {"t": 1000.0}
    monkeypatch.setattr(time, "monotonic", lambda: clock["t"])
    try:
        assert cb.duplicate_question_guard_enabled() is True
        cb.record_main_question(accepted_duplicate=True)  # ratio 1.0 > 0.15 -> alert starts
        assert cb.duplicate_question_guard_enabled() is True
        clock["t"] += cb.DUPLICATE_AUTO_ROLLBACK_SEC
        cb.record_main_question(accepted_duplicate=True)
        assert cb.duplicate_question_guard_enabled() is False
        monkeypatch.setenv("DUPLICATE_QUESTION_GUARD_ENABLED", "true")
        assert cb.duplicate_question_guard_enabled() is False  # latched until reset
    finally:
        cb.reset_duplicate_metrics_for_tests()
    assert cb.duplicate_question_guard_enabled() is True
    monkeypatch.setenv("DUPLICATE_QUESTION_GUARD_ENABLED", "off")
    assert cb.duplicate_question_guard_enabled() is False


def test_legacy_public_names_importable():
    for name in (
        "TurnLike", "trim_recent_turns", "overlap_score", "question_overlap_against_history",
        "is_duplicate_question", "merge_compressed_summary", "build_keyword_context",
        "keywords_from_cv_json", "clamp_spoken_text", "enforce_single_question",
        "extract_expected_concepts", "scrub_ungrounded_proper_nouns", "prepare_spoken_turn",
        "format_history_block", "duplicate_question_guard_enabled", "record_main_question",
        "reset_duplicate_metrics_for_tests", "estimate_prompt_tokens", "turn_count_bucket",
        "build_covered_topics_hint", "DEFAULT_RECENT_TURNS", "DEFAULT_MAX_SPOKEN_WORDS",
        "DEFAULT_OVERLAP_THRESHOLD", "DUPLICATE_ACCEPTED_ALERT_RATIO",
        "DUPLICATE_ALERT_WINDOW_SEC", "DUPLICATE_AUTO_ROLLBACK_SEC",
    ):
        assert hasattr(cb, name), name
