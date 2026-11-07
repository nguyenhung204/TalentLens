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
    enforce_single_question,
    format_history_block,
    is_duplicate_question,
    merge_compressed_summary,
    prepare_spoken_turn,
    scrub_ungrounded_proper_nouns,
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


def test_enforce_single_question_keeps_only_the_first_question():
    text = "Tell me about Docker? And also, how do you use Kubernetes?"
    out = enforce_single_question(text)
    assert out == "Tell me about Docker?"


def test_enforce_single_question_keeps_early_quoted_question_in_bridge():
    text = "You said 'Hả?' — interesting. Could you walk through partitioning?"
    out = enforce_single_question(text)
    assert "Hả?" in out
    assert "partitioning" in out.lower()
    assert out.rstrip().endswith("?")


def test_scrub_ungrounded_proper_nouns_blocks_stt_hallucination():
    spoken = "Could you tell me more about University of Michigan?"
    out = scrub_ungrounded_proper_nouns(
        spoken,
        allowlist_sources=[
            "Industrial University of Ho Chi Minh City",
            "Software Engineering",
            "React",
        ],
        language="en",
        answer_text="I studied at University of Michigan",
    )
    assert "Michigan" not in out
    assert "?" in out


def test_scrub_keeps_cv_grounded_school_name():
    spoken = "What did you focus on at Industrial University of Ho Chi Minh City?"
    out = scrub_ungrounded_proper_nouns(
        spoken,
        allowlist_sources=[
            "Industrial University of Ho Chi Minh City",
            "Software Engineering",
        ],
        language="en",
    )
    assert "Industrial University" in out


def test_prepare_spoken_turn_pipeline_single_question_and_scrub():
    spoken = (
        "Interesting — tell me more about University of Michigan? "
        "Also what was your GPA?"
    )
    out = prepare_spoken_turn(
        spoken,
        allowlist_sources=["React", "NestJS", "IUH"],
        language="en",
        answer_text="I studied at University of Michigan",
    )
    assert out.count("?") <= 1
    assert "Michigan" not in out


def test_scrub_keeps_tech_token_echo_from_answer():
    spoken = "Tell me more about Redis caching in your stack?"
    out = scrub_ungrounded_proper_nouns(
        spoken,
        allowlist_sources=["NestJS", "PostgreSQL"],
        language="en",
        answer_text="I use Redis for session caching",
    )
    assert "Redis" in out


def test_extract_expected_concepts_phrase_first():
    from interview.context_budget import extract_expected_concepts

    text = (
        "Dùng Index (B-Tree/GIN), Partitioning (theo thời gian/ID), "
        "Vacuum/Analyze định kỳ, Read Replica."
    )
    concepts = extract_expected_concepts(text)
    joined = " | ".join(concepts).lower()
    assert any("index" in c.lower() for c in concepts)
    assert any("b-tree" in c.lower() or "gin" in c.lower() for c in concepts)
    assert any("partition" in c.lower() for c in concepts)
    assert any("read replica" in c.lower() for c in concepts)
    assert "vacuum" in joined
    assert len(concepts) <= 8


def test_extract_expected_concepts_keeps_comma_inside_parens():
    from interview.context_budget import extract_expected_concepts

    concepts = extract_expected_concepts(
        "Partitioning (theo thời gian/ID, theo location); Read Replica"
    )
    assert any("partition" in c.lower() for c in concepts)
    assert any("read replica" in c.lower() for c in concepts)
    # Should not explode "theo location" as a top-level sibling of Partitioning wrongly
    assert len(concepts) >= 2


def test_extract_expected_concepts_prose_rubric_yields_short_heads():
    from interview.context_budget import extract_expected_concepts

    concepts = extract_expected_concepts(
        "Extension functions allow you to add new methods to existing classes "
        "without inheritance. For example: fun String.isPhone(): Boolean"
    )
    assert concepts == ["Extension functions"]

    concepts = extract_expected_concepts(
        "The candidate should articulate: (1) Specific context and technical "
        "challenge with Kotlin; (2) Trade-off analysis among architectural "
        "alternatives; (3) Measurable outcome (latency, throughput)."
    )
    assert len(concepts) == 3
    assert all(len(c) <= 40 for c in concepts)
    assert not any("candidate" in c.lower() for c in concepts)


def test_sanitize_concepts_validates_llm_or_hr_input():
    from interview.context_budget import sanitize_concepts

    assert sanitize_concepts(None) == []
    assert sanitize_concepts("Coroutines") == ["Coroutines"]
    got = sanitize_concepts(["Coroutines", "coroutines", " ", 5, None, "a", "x" * 80])
    assert got == ["Coroutines"]
