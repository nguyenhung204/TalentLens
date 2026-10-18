from __future__ import annotations

import os
import sys
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview.session_eval import evaluate_session


def test_evaluate_session_maps_coverage_and_aligns_quote():
    client = MagicMock()
    client.generate_json.return_value = {
        "overall_score": 8.0,
        "performance_rating": "good",
        "summary_text": "Solid session.",
        "strengths": ["systems thinking"],
        "areas_for_improvement": ["depth"],
        "recommendations": ["probe scale"],
        "coverage": [
            {
                "concept": "polymorphism",
                "status": "covered",
                "quote": "I used polymorphism via the strategy pattern.",
                "source_question_index": 3,
                "assigned_question_index": 1,
            }
        ],
        "per_question": [
            {
                "question_index": 1,
                "question_id": "hr-q-1",
                "score": 8.0,
                "answer_summary": "Covered OOP later.",
                "expected_answer_fit": "strong_match",
                "semantic_match": {
                    "matched_concepts": ["polymorphism"],
                    "missing_concepts": [],
                    "hr_notes": "Evidence in Q3",
                },
                "strengths": ["transfer"],
                "weaknesses": [],
                "improvement_suggestions": [],
            },
            {
                "question_index": 3,
                "score": 8.0,
                "evidence": [
                    {
                        "quote": "I used polymorphism via the strategy pattern.",
                        "source_question_index": 3,
                    }
                ],
            },
        ],
    }
    req = pb2.SessionEvaluationRequest(
        session_id="s1",
        turns=[
            pb2.SessionEvaluationTurn(
                question_index=1,
                question_id="hr-q-1",
                question_text="Explain OOP.",
                answer_text="I talked about classes.",
                expected_concepts=["polymorphism"],
            ),
            pb2.SessionEvaluationTurn(
                question_index=3,
                question_id="hr-q-3",
                question_text="Patterns?",
                answer_text="I used polymorphism via the strategy pattern.",
            ),
        ],
    )
    chapters = [
        {
            "question_index": 3,
            "sentence_index": 0,
            "start_ms": 41000,
            "end_ms": 43000,
            "sentence_text": "I used polymorphism via the strategy pattern.",
        }
    ]
    resp = evaluate_session(client, req, chapters=chapters, language_preference="en")
    assert resp.overall_score == 8.0
    assert len(resp.coverage) == 1
    assert resp.coverage[0].status == "covered"
    assert resp.coverage[0].source_question_index == 3
    assert resp.coverage[0].assigned_question_index == 1
    assert resp.coverage[0].start_ms == 41000
    assert resp.per_question[0].question_id == "hr-q-1"
    # Q1's evidence was spoken in Q3: credited and labelled.
    assert "Supplemented in Q3" in resp.per_question[0].semantic_match.hr_notes
