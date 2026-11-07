"""Per-question depth: evidence + follow-up reach the report, hints are derived."""

from __future__ import annotations

import os
import sys
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview.evaluation.session_prompts import build_session_prompts, turn_views
from interview.evaluation.session_verify import EVIDENCE_MARK, FOLLOW_UP_MARK
from interview.session_eval import evaluate_session

ANSWER = (
    "Extension functions allow you to add new methods to existing classes "
    "without inheriting or modifying the original class."
)


def _request() -> pb2.SessionEvaluationRequest:
    return pb2.SessionEvaluationRequest(
        session_id="s1",
        language_preference="en",
        turns=[
            pb2.SessionEvaluationTurn(
                question_index=1,
                question_id="q1",
                question_text="What are extension functions in Kotlin?",
                answer_text=ANSWER,
                expected_answer=(
                    "Extension functions allow you to add new methods to existing "
                    "classes without inheritance. They are resolved statically."
                ),
            )
        ],
    )


def _draft(**overrides):
    item = {
        "question_index": 1,
        "score": 6,
        "evidence": [
            {"quote": "add new methods to existing classes", "source_question_index": 1},
            {"quote": "this quote was never said", "source_question_index": 1},
        ],
        "answer_summary": "Defined extension functions.",
        "expected_answer_fit": "strong_match",
        "semantic_match": {
            "matched_concepts": ["add methods without inheritance"],
            "missing_concepts": ["resolved statically"],
            "hr_notes": "Definition correct; static dispatch not mentioned.",
        },
        "strengths": ["Correct definition"],
        "weaknesses": ["Does not say they are resolved statically"],
        "improvement_suggestions": ["Explain static resolution with an example"],
        "follow_up_suggestion": "What happens if a member has the same signature?",
    }
    item.update(overrides)
    return {"summary_text": "ok", "coverage": [], "per_question": [item]}


def _run(draft):
    client = MagicMock()
    client.generate_json.return_value = draft
    return evaluate_session(client, _request())


def test_verified_evidence_and_follow_up_are_carried_in_hr_notes():
    pq = _run(_draft()).per_question[0]
    lines = pq.semantic_match.hr_notes.splitlines()
    assert f"{EVIDENCE_MARK} add new methods to existing classes" in lines
    assert not any("never said" in line for line in lines)  # invented quote dropped
    assert f"{FOLLOW_UP_MARK} What happens if a member has the same signature?" in lines
    assert "Definition correct; static dispatch not mentioned." in lines


def test_strong_match_with_missing_concepts_is_downgraded():
    pq = _run(_draft()).per_question[0]
    assert pq.expected_answer_fit == "partial_match"
    assert list(pq.semantic_match.missing_concepts) == ["resolved statically"]


def test_concepts_are_derived_from_expected_answer_when_hints_absent():
    views = turn_views(list(_request().turns))
    assert views[0].expected_concepts  # was [] before
    system, user = build_session_prompts(
        views, job_description="", language="en", language_instruction="", untrusted_notice=""
    )
    assert "expected concepts:" in user
    assert "follow_up_suggestion" in system
    assert "never a bare" in system  # specificity rule present
