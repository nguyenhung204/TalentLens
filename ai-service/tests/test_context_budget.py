"""Unit tests for context_budget helpers."""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from interview.canary import canary_bucket
from interview.context_budget import (
    build_keyword_context,
    clamp_spoken_text,
    format_history_block,
    is_duplicate_question,
    merge_compressed_summary,
    trim_recent_turns,
)

FIXTURE = Path(__file__).resolve().parents[2] / "fixtures" / "canary_session_ids.json"


def test_trim_recent_turns_keeps_last_five():
    turns = [{"role": "assistant", "text": f"q{i}"} for i in range(10)]
    recent = trim_recent_turns(turns, n=5)
    assert len(recent) == 5
    assert recent[0].text == "q5"
    assert recent[-1].text == "q9"


def test_build_keyword_context_keeps_skills_positive():
    jd = "We need a Senior Backend Engineer with Docker, Kubernetes, and PostgreSQL."
    cv = {"skills": ["Python", "FastAPI", "Redis"], "experience": ["Built microservices"]}
    kw = build_keyword_context(jd_text=jd, cv_structured=cv)
    assert "Docker" in kw or "docker" in kw.lower()
    assert "Python" in kw
    assert "Kubernetes" in kw or "kubernetes" in kw.lower()
    # Must not dump full JD prose
    assert "We need a Senior" not in kw


def test_format_history_excludes_full_cv_blob():
    turns = [
        {"role": "assistant", "text": "Tell me about Docker."},
        {"role": "candidate", "text": "I used containers."},
    ]
    block = format_history_block(turns, compressed_summary="Covered microservices", n=5)
    assert "Earlier summary" in block
    assert "Docker" in block
    assert '{"skills"' not in block


def test_clamp_spoken_sentence_boundary_en():
    text = "Thank you for that answer. Let us continue to the next topic now please carefully."
    out = clamp_spoken_text(text, max_words=12)
    assert out.endswith(".")
    assert len(out.split()) <= 12
    assert "carefully" not in out


def test_clamp_spoken_sentence_boundary_vi():
    text = "Cảm ơn bạn đã chia sẻ. Chúng ta sẽ chuyển sang câu hỏi tiếp theo ngay bây giờ."
    out = clamp_spoken_text(text, max_words=10)
    assert len(out.split()) <= 10
    assert "Cảm ơn" in out


def test_duplicate_question_detects_overlap():
    history = [
        {"role": "assistant", "text": "Can you explain how Docker containers work in production?"},
        {"role": "candidate", "text": "Yes I used Docker daily."},
    ]
    assert is_duplicate_question(
        "Please explain how Docker containers work in production environments.",
        recent_turns=history,
    )
    assert not is_duplicate_question(
        "How do you design a PostgreSQL schema for multi-tenant SaaS?",
        recent_turns=history,
    )


def test_merge_compressed_summary_heuristic():
    dropped = [
        {"role": "assistant", "text": "Tell me about microservices."},
        {"role": "candidate", "text": "I split billing and auth services."},
    ]
    summary = merge_compressed_summary("", dropped)
    assert "microservices" in summary.lower() or "billing" in summary.lower()


def test_build_covered_topics_hint():
    from interview.context_budget import build_covered_topics_hint

    turns = [
        {"role": "assistant", "text": "Explain Docker networking."},
        {"role": "candidate", "text": "I used bridge networks."},
        {"role": "assistant", "text": "How do you tune PostgreSQL?"},
    ]
    hint = build_covered_topics_hint(turns)
    assert "Docker" in hint
    assert "PostgreSQL" in hint


def test_sanitize_answer_absent():
    from interview.eval_models import sanitize_critic_notes

    answer = "I implemented Redis caching with TTL and stampede locks for the catalog."
    notes = f"Too lenient because: {answer}"
    out = sanitize_critic_notes(notes, answer)
    assert "stampede locks" not in out.lower()
    assert "[redacted]" in out


def test_canary_bucket_matches_shared_fixture():
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for row in data:
        assert canary_bucket(row["session_id"], row["salt"]) == row["bucket"]
