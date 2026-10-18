"""R4-H: holistic evaluation is whole-session, formula-scored, quote-verified and bilingual-fair.

The LLM is a scripted fake: every assertion is deterministic.
"""

from __future__ import annotations

import os
import sys
from typing import Any

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from cv_analysis.groq_client import GroqLLMClientError
from interview.application.errors import LLMServiceError
from interview.evaluation.session import evaluate_session, max_tokens_for

REVIEW = "[needs_human_review]"


class ScriptedLLM:
    """Returns queued responses (dict or exception) and records every call."""

    def __init__(self, *responses: Any) -> None:
        self.responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    def generate_json(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if not self.responses:
            raise AssertionError("unexpected extra LLM call")
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def turn(index: int, question: str, answer: str = "", **extra: Any) -> pb2.SessionEvaluationTurn:
    exchanges = [
        pb2.SessionEvaluationExchange(kind=k, prompt=p, answer=a)
        for k, p, a in extra.pop("exchanges", [])
    ]
    return pb2.SessionEvaluationTurn(
        question_index=index,
        question_id=f"q-{index}",
        question_text=question,
        answer_text=answer,
        exchanges=exchanges,
        **extra,
    )


def request(*turns: pb2.SessionEvaluationTurn, language: str = "en") -> pb2.SessionEvaluationRequest:
    return pb2.SessionEvaluationRequest(
        session_id="s-1", job_description_text="Backend engineer", turns=list(turns),
        language_preference=language,
    )


def pq(index: int, score: Any, *quotes: tuple[str, int], **extra: Any) -> dict[str, Any]:
    return {
        "question_index": index,
        "score": score,
        "evidence": [{"quote": q, "source_question_index": s} for q, s in quotes],
        "answer_summary": extra.pop("answer_summary", f"summary {index}"),
        **extra,
    }


def draft(*items: dict[str, Any], summary: str = "Balanced session.", coverage: list | None = None) -> dict:
    return {
        "summary_text": summary,
        "strengths": ["clear"],
        "areas_for_improvement": ["depth"],
        "recommendations": ["probe scale"],
        "coverage": coverage or [],
        "per_question": list(items),
    }


EN_Q1 = "I send an idempotency key with each request and store the response."
EN_Q2 = "We cache reads in Redis with a TTL."


def test_english_session_overall_is_mean_and_rating_is_band():
    llm = ScriptedLLM(draft(pq(1, 9, ("I send an idempotency key", 1)), pq(2, 5, ("cache reads in Redis", 2))))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1), turn(2, "Caching?", EN_Q2)))
    assert resp.overall_score == pytest.approx(7.0)
    assert resp.performance_rating == "good"
    assert [p.score for p in resp.per_question] == [9.0, 5.0]
    assert [p.question_id for p in resp.per_question] == ["q-1", "q-2"]
    call = llm.calls[0]
    assert call["temperature"] == 0.0
    assert call["max_tokens"] == max_tokens_for(2)
    # The model is never asked for an overall score.
    assert "overall_score" not in call["system_prompt"]
    assert REVIEW not in resp.summary_text


def test_llm_overall_and_rating_are_ignored():
    payload = draft(pq(1, 2, ("I send an idempotency key", 1)))
    payload.update(overall_score=9.5, performance_rating="excellent")
    resp = evaluate_session(ScriptedLLM(payload), request(turn(1, "Retry safety?", EN_Q1)))
    assert resp.overall_score == pytest.approx(2.0)
    assert resp.performance_rating == "poor"


def test_zero_score_stays_zero_and_invalid_score_needs_review():
    llm = ScriptedLLM(draft(pq(1, 0), pq(2, "n/a", ("cache reads in Redis", 2))))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1), turn(2, "Caching?", EN_Q2)))
    assert resp.per_question[0].score == 0.0
    assert REVIEW not in resp.per_question[0].answer_summary
    assert REVIEW in resp.per_question[1].answer_summary
    assert resp.per_question[1].score == 0.0


def test_scores_are_clamped():
    llm = ScriptedLLM(draft(pq(1, 14, ("I send an idempotency key", 1)), pq(2, -3)))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1), turn(2, "Caching?", EN_Q2)))
    assert [p.score for p in resp.per_question] == [10.0, 0.0]



def test_scores_round_to_one_decimal_before_rating():
    # 4.97 is shown as 5.0 (numeric(3,1), toFixed(1)), so it must be "average".
    llm = ScriptedLLM(draft(pq(1, 4.97, ("I send an idempotency key", 1))))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1)))
    assert resp.per_question[0].score == pytest.approx(5.0)
    assert resp.overall_score == pytest.approx(5.0)
    assert resp.performance_rating == "average"


def test_overall_from_rounds_half_up_before_rating():
    from interview.evaluation.session_verify import overall_from

    class Q:
        def __init__(self, score: float) -> None:
            self.score = score

    # mean 8.45 -> shown 8.5 -> "excellent" (not "good" from the raw mean)
    assert overall_from([Q(8.4), Q(8.5)]) == (8.5, "excellent")
    assert overall_from([]) == (0.0, "poor")

VI_Q1 = "Em dùng message queue để các service trao đổi với nhau."
VI_Q3 = "Lần đó đơn hàng bị trừ kho hai lần, nên em làm thêm outbox pattern và consumer idempotent."


def test_vietnamese_answer_completed_later_is_credited_with_source():
    llm = ScriptedLLM(
        draft(
            pq(1, 7, ("Em dùng message queue", 1), ("em làm thêm outbox pattern và consumer idempotent", 3)),
            pq(2, 6, ("Em viết test", 2)),
            pq(3, 8, ("em làm thêm outbox pattern", 3)),
            summary="Ứng viên trình bày rõ ràng, có ví dụ thực tế.",
        )
    )
    resp = evaluate_session(
        llm,
        request(
            turn(1, "Đảm bảo nhất quán dữ liệu?", VI_Q1),
            turn(2, "Bạn test thế nào?", "Em viết test cho từng service."),
            turn(3, "Kể một sự cố production.", VI_Q3),
            language="vi",
        ),
    )
    q1 = resp.per_question[0]
    assert q1.score == 7.0
    assert "Bổ sung ở câu 3" in q1.semantic_match.hr_notes
    assert REVIEW not in q1.answer_summary
    assert resp.overall_score == pytest.approx(7.0)
    system = llm.calls[0]["system_prompt"]
    assert "Vietnamese" in system and "VERBATIM" in system
    # Quotes are exempt from the "no English" rule used for conversation.
    assert "Do not use any English" not in system


def test_skipped_question_is_listed_and_scores_zero():
    llm = ScriptedLLM(draft(pq(1, 8, ("I send an idempotency key", 1)), pq(2, 6)))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1), turn(2, "Caching?", "")))
    user = llm.calls[0]["user_prompt"]
    assert "[Q2]" in user and "NOT ANSWERED" in user
    assert resp.per_question[1].score == 0.0
    assert resp.per_question[1].expected_answer_fit == "no_match"
    assert resp.overall_score == pytest.approx(4.0)


def test_skipped_question_answered_elsewhere_keeps_credit():
    llm = ScriptedLLM(
        draft(pq(1, 8, ("I send an idempotency key", 1), ("cache reads in Redis", 1)), pq(2, 6, ("cache reads in Redis", 1)))
    )
    resp = evaluate_session(
        llm, request(turn(1, "Retry safety?", EN_Q1 + " " + EN_Q2), turn(2, "Caching?", ""))
    )
    assert resp.per_question[1].score == 6.0
    assert "Supplemented in Q1" in resp.per_question[1].semantic_match.hr_notes


def test_question_missing_from_model_output_is_flagged():
    llm = ScriptedLLM(draft(pq(1, 8, ("I send an idempotency key", 1))))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1), turn(2, "Caching?", EN_Q2)))
    assert len(resp.per_question) == 2
    assert REVIEW in resp.per_question[1].answer_summary
    assert REVIEW in resp.summary_text


def test_invented_quote_is_dropped_and_sent_to_review():
    llm = ScriptedLLM(draft(pq(1, 9, ("I designed a Kubernetes operator for autoscaling", 1)), pq(2, 5, ("cache reads in Redis", 2))))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1), turn(2, "Caching?", EN_Q2)))
    q1 = resp.per_question[0]
    assert REVIEW in q1.answer_summary
    assert "Removed 1 quote" in q1.semantic_match.hr_notes
    assert "No quote supporting this score" in q1.semantic_match.hr_notes
    assert REVIEW in resp.summary_text


def test_covered_concept_without_valid_quote_becomes_vague():
    coverage = [
        {"concept": "idempotency", "status": "covered", "quote": "I send an idempotency key", "source_question_index": 1, "assigned_question_index": 1},
        {"concept": "sharding", "status": "covered", "quote": "we shard by tenant id", "source_question_index": 1, "assigned_question_index": 1},
    ]
    llm = ScriptedLLM(draft(pq(1, 7, ("I send an idempotency key", 1)), coverage=coverage))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1)))
    statuses = {c.concept: (c.status, c.quote) for c in resp.coverage}
    assert statuses["idempotency"] == ("covered", "I send an idempotency key")
    assert statuses["sharding"] == ("vague", "")


def test_mixed_vietnamese_english_quote_is_valid():
    answer = "Mình dùng connection pool để giới hạn số kết nối, và set timeout cho mỗi query."
    llm = ScriptedLLM(draft(pq(1, 8, ("dùng connection pool để giới hạn số kết nối", 1)), summary="Trả lời đúng trọng tâm."))
    resp = evaluate_session(llm, request(turn(1, "Database quá tải thì sao?", answer, expected_concepts=["connection pooling"]), language="vi"))
    assert resp.per_question[0].score == 8.0
    assert REVIEW not in resp.per_question[0].answer_summary
    system = llm.calls[0]["system_prompt"]
    assert "match its concepts by MEANING" in system
    assert "Do not penalise language choice" in system


def test_low_confidence_span_is_marked_and_decisive_quote_needs_review():
    answer = "Em dùng Redis để cache và dùng outbox pattern để gửi event."
    llm = ScriptedLLM(draft(pq(1, 7, ("dùng outbox pattern để gửi event", 1)), summary="Có kinh nghiệm thực tế."))
    resp = evaluate_session(
        llm,
        request(turn(1, "Gửi event tin cậy?", answer, low_confidence_segments=["outbox pattern để gửi event"]), language="vi"),
    )
    assert "[nghe không rõ: outbox pattern để gửi event]" in llm.calls[0]["user_prompt"]
    q1 = resp.per_question[0]
    assert REVIEW in q1.answer_summary
    assert "nghe không rõ" in q1.semantic_match.hr_notes
    assert q1.score == 7.0  # recognition problems never lower the score


def test_low_confidence_outside_evidence_does_not_flag():
    answer = "Em dùng Redis để cache và dùng outbox pattern để gửi event."
    llm = ScriptedLLM(draft(pq(1, 7, ("dùng outbox pattern để gửi event", 1)), summary="Có kinh nghiệm thực tế."))
    resp = evaluate_session(llm, request(turn(1, "Gửi event?", answer, low_confidence_segments=["Redis để cache"]), language="vi"))
    assert REVIEW not in resp.per_question[0].answer_summary


def test_follow_up_prompts_reach_the_evaluator_in_order():
    exchanges = [
        ("main", "", "I would use a queue."),
        ("follow_up", "What happens if the consumer crashes?", "Messages stay unacked and get redelivered."),
    ]
    llm = ScriptedLLM(draft(pq(1, 7, ("get redelivered", 1))))
    evaluate_session(
        llm,
        request(turn(1, "Design async processing.", "I would use a queue.\nMessages stay unacked and get redelivered.", exchanges=exchanges)),
    )
    user = llm.calls[0]["user_prompt"]
    assert "Interviewer (follow_up)" in user
    assert user.index("I would use a queue.") < user.index("What happens if the consumer crashes?") < user.index("get redelivered")


def test_offline_transcript_wins_over_stale_live_replies():
    exchanges = [("main", "", "i would use a cue"), ("clarify", "Could you expand?", "messages get redelivered")]
    llm = ScriptedLLM(draft(pq(1, 6, ("messages get redelivered", 1))))
    evaluate_session(
        llm,
        request(turn(1, "Design async processing.", "I would use a queue, messages get redelivered.", exchanges=exchanges, answer_corrected=True)),
    )
    user = llm.calls[0]["user_prompt"]
    assert "(clarify) Could you expand?" in user
    assert "HR-corrected transcript" in user
    assert "i would use a cue" not in user


def test_expected_answer_is_not_truncated_and_kept_with_concepts():
    expected = "Use an idempotency key persisted with the response; " + "retries return the stored result. " * 4
    llm = ScriptedLLM(draft(pq(1, 7, ("I send an idempotency key", 1))))
    evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1, expected_concepts=["idempotency"], expected_answer=expected)))
    user = llm.calls[0]["user_prompt"]
    assert "expected concepts: idempotency" in user
    assert "retries return the stored result. retries return the stored result." in user


def test_truncated_json_retries_once_with_larger_budget():
    parse_error = GroqLLMClientError("Failed to parse JSON from model=m: {\"per_q", model="m")
    llm = ScriptedLLM(parse_error, draft(pq(1, 7, ("I send an idempotency key", 1))))
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1)))
    assert resp.per_question[0].score == 7.0
    assert llm.calls[1]["max_tokens"] > llm.calls[0]["max_tokens"]


def test_second_unusable_draft_raises_for_per_question_fallback():
    llm = ScriptedLLM({"summary_text": "no per_question"}, {"per_question": "oops"})
    with pytest.raises(LLMServiceError):
        evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1)))
    assert len(llm.calls) == 2


def test_transport_error_is_not_retried():
    llm = ScriptedLLM(GroqLLMClientError("rate limited", model="m", status_code=429))
    with pytest.raises(LLMServiceError):
        evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1)))
    assert len(llm.calls) == 1


def test_contradicting_summary_is_rewritten_from_computed_scores():
    llm = ScriptedLLM(
        draft(pq(1, 3, ("I send an idempotency key", 1)), summary="An excellent candidate, 9/10 overall."),
        {"summary_text": "The answer covered retries only partially.", "strengths": ["named idempotency"]},
    )
    resp = evaluate_session(llm, request(turn(1, "Retry safety?", EN_Q1)))
    assert resp.summary_text == "The answer covered retries only partially."
    assert "3.0/10" in llm.calls[1]["user_prompt"]
    assert resp.overall_score == pytest.approx(3.0)


def test_summary_rewrite_failure_falls_back_to_template():
    llm = ScriptedLLM(
        draft(pq(1, 3, ("Em dùng message queue", 1)), summary="Ứng viên xuất sắc."),
        GroqLLMClientError("boom", model="m"),
    )
    resp = evaluate_session(llm, request(turn(1, "Nhất quán dữ liệu?", VI_Q1), language="vi"))
    assert resp.summary_text.startswith("Điểm tổng 3.0/10")


def test_max_tokens_scale_with_question_count():
    assert max_tokens_for(1) < max_tokens_for(8) <= 8000
    assert max_tokens_for(40) == 8000
