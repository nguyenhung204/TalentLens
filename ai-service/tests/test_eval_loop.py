"""Tests for eval_loop and critic_notes sanitization."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from interview.eval_loop import run_evaluation_loop
from interview.eval_models import sanitize_critic_notes


def test_sanitize_redacts_answer_substring():
    answer = "I implemented Redis caching with TTL and stampede locks for the catalog."
    notes = (
        "Too lenient. The draft repeats: I implemented Redis caching with TTL "
        "and stampede locks for the catalog. Prefer meta critique only."
    )
    out = sanitize_critic_notes(notes, answer)
    assert "[redacted]" in out
    assert len(out) <= 500


def test_sanitize_truncates():
    notes = "x" * 800
    out = sanitize_critic_notes(notes, "short answer")
    assert len(out) <= 500


def test_eval_loop_pass_skips_revise():
    calls: list[str] = []

    def gen(**kwargs):
        calls.append(kwargs["system_prompt"][:20])
        if "strict HR evaluation critic" in kwargs["system_prompt"]:
            return {"pass": True, "notes": "ok"}
        return {}

    draft = {
        "score": 7,
        "strengths": ["clear"],
        "weaknesses": ["thin"],
        "improvement_suggestions": ["examples"],
        "expected_answer_fit": "partial_match",
    }
    model = run_evaluation_loop(
        draft=draft,
        generate_json=gen,
        critic_user_prompt="ctx",
        revise_user_prompt="ctx",
        answer_text="hello world answer text here!!",
    )
    assert model.critic_passed is True
    assert model.needs_human_review is False
    assert len(calls) == 1


def test_eval_loop_empty_critic_flags_review(monkeypatch):
    monkeypatch.setenv("EVAL_CRITIC_ENABLED", "true")
    state = {"n": 0}

    def gen(**kwargs):
        state["n"] += 1
        sp = kwargs["system_prompt"]
        if "strict HR evaluation critic" in sp:
            return {}  # missing pass → fail-open must not apply
        return {
            "score": 8,
            "strengths": ["ok"],
            "weaknesses": ["ok"],
            "improvement_suggestions": ["ok"],
            "expected_answer_fit": "partial_match",
        }

    draft = {
        "score": 9,
        "strengths": ["ok"],
        "weaknesses": ["ok"],
        "improvement_suggestions": ["ok"],
        "expected_answer_fit": "strong_match",
    }
    model = run_evaluation_loop(
        draft=draft,
        generate_json=gen,
        critic_user_prompt="ctx",
        revise_user_prompt="ctx",
        answer_text="candidate spoke about many unrelated hobbies and travel plans.",
    )
    assert model.needs_human_review is True


def test_eval_loop_reject_revise_still_fail_flags_review(monkeypatch):
    monkeypatch.setenv("EVAL_CRITIC_ENABLED", "true")
    state = {"n": 0}

    def gen(**kwargs):
        state["n"] += 1
        sp = kwargs["system_prompt"]
        if "strict HR evaluation critic" in sp:
            return {"pass": False, "notes": "too lenient vs rubric"}
        return {
            "score": 8,
            "strengths": ["improved"],
            "weaknesses": ["still thin"],
            "improvement_suggestions": ["more depth"],
            "expected_answer_fit": "partial_match",
        }

    draft = {
        "score": 9,
        "strengths": ["ok"],
        "weaknesses": ["ok"],
        "improvement_suggestions": ["ok"],
        "expected_answer_fit": "strong_match",
    }
    model = run_evaluation_loop(
        draft=draft,
        generate_json=gen,
        critic_user_prompt="ctx",
        revise_user_prompt="ctx",
        answer_text="candidate spoke about many unrelated hobbies and travel plans.",
    )
    assert model.needs_human_review is True
    assert state["n"] >= 3
