"""LLM failures map to retryable gRPC codes; scoring RPCs use the eval lane; TTS pool is bounded."""

from __future__ import annotations

import threading
from unittest.mock import MagicMock

import grpc
import pytest

import ai_service_pb2 as pb2
from ai_servicer import AIServiceServicer
from cv_analysis.groq_client import (
    LANE_EVAL,
    FailureClassification,
    GroqLLMClientError,
    current_llm_budget,
)
from infrastructure.service_registry import ServiceRegistry
from interview.application.errors import LLMServiceError
from servicer_support.llm_status import grpc_status_for_llm_failure
from servicer_support.tts_persistence import TTSPersistenceExecutor


class _Aborted(Exception):
    pass


def _context() -> MagicMock:
    context = MagicMock()
    context.time_remaining.return_value = 30.0
    context.is_active.return_value = True
    context.invocation_metadata.return_value = []

    def abort(code, details):
        raise _Aborted(code, details)

    context.abort.side_effect = abort
    return context


def _wrapped(classification: FailureClassification | None) -> LLMServiceError:
    try:
        raise GroqLLMClientError("boom", classification=classification)
    except GroqLLMClientError as cause:
        try:
            raise LLMServiceError("failed", operation="x") from cause
        except LLMServiceError as exc:
            return exc


@pytest.mark.parametrize(
    ("classification", "code"),
    [
        (FailureClassification.BUDGET_EXHAUSTED, grpc.StatusCode.DEADLINE_EXCEEDED),
        (FailureClassification.LANE_SATURATED, grpc.StatusCode.RESOURCE_EXHAUSTED),
        (FailureClassification.RATE_LIMIT_EXHAUSTED, grpc.StatusCode.RESOURCE_EXHAUSTED),
        (FailureClassification.TRANSIENT_INFRA_ERROR, grpc.StatusCode.UNAVAILABLE),
        (None, grpc.StatusCode.UNAVAILABLE),
    ],
)
def test_status_mapping_follows_cause_chain(classification, code):
    assert grpc_status_for_llm_failure(_wrapped(classification)) == code


def _servicer(llm_service) -> AIServiceServicer:
    registry = ServiceRegistry()
    registry.llm_service = llm_service
    return AIServiceServicer(registry)


@pytest.mark.parametrize(
    ("rpc", "method", "rpc_request"),
    [
        ("EvaluateAnswer", "evaluate_answer", pb2.EvaluationRequest(session_id="s")),
        ("EvaluateSession", "evaluate_session", pb2.SessionEvaluationRequest(session_id="s")),
        ("GenerateSessionSummary", "generate_session_summary", pb2.SessionSummaryRequest(session_id="s")),
        ("GenerateQuestion", "generate_question", pb2.QuestionRequest(session_id="s")),
        ("RouteNextTurn", "route_next_turn", pb2.RouteNextTurnRequest(session_id="s")),
    ],
)
def test_llm_failure_aborts_with_mapped_status_never_stub(rpc, method, rpc_request):
    llm = MagicMock()
    getattr(llm, method).side_effect = _wrapped(FailureClassification.LANE_SATURATED)
    context = _context()
    with pytest.raises(_Aborted) as exc_info:
        getattr(_servicer(llm), rpc)(rpc_request, context)
    assert exc_info.value.args[0] == grpc.StatusCode.RESOURCE_EXHAUSTED
    assert "lane_saturated" in exc_info.value.args[1]


def test_abort_that_does_not_raise_still_never_returns_stub_score():
    llm = MagicMock()
    llm.evaluate_answer.side_effect = _wrapped(FailureClassification.BUDGET_EXHAUSTED)
    context = _context()
    context.abort.side_effect = None
    with pytest.raises(LLMServiceError):
        _servicer(llm).EvaluateAnswer(pb2.EvaluationRequest(session_id="s"), context)
    context.abort.assert_called_once()
    assert context.abort.call_args.args[0] == grpc.StatusCode.DEADLINE_EXCEEDED


@pytest.mark.parametrize(
    ("rpc", "method", "rpc_request"),
    [
        ("EvaluateAnswer", "evaluate_answer", pb2.EvaluationRequest(session_id="s")),
        ("EvaluateSession", "evaluate_session", pb2.SessionEvaluationRequest(session_id="s")),
        ("GenerateSessionSummary", "generate_session_summary", pb2.SessionSummaryRequest(session_id="s")),
    ],
)
def test_scoring_rpcs_run_on_eval_lane(rpc, method, rpc_request):
    seen = []
    llm = MagicMock()
    getattr(llm, method).side_effect = lambda *_a, **_k: seen.append(current_llm_budget())
    getattr(_servicer(llm), rpc)(rpc_request, _context())
    assert seen and seen[0].lane == LANE_EVAL


def test_tts_persistence_pool_is_bounded_and_drains_on_shutdown():
    release = threading.Event()
    started = threading.Semaphore(0)
    done: list[int] = []

    def persist(request, _chunks):
        started.release()
        release.wait(5.0)
        done.append(request)

    executor = TTSPersistenceExecutor(persist, max_workers=2, max_pending=3)
    futures = [executor.submit(i, []) for i in range(3)]
    assert all(f is not None for f in futures)
    assert executor.submit(99, []) is None  # backlog full → skipped, not queued
    assert started.acquire(timeout=5.0) and started.acquire(timeout=5.0)
    release.set()
    executor.shutdown(wait=True)
    assert sorted(done) == [0, 1, 2]
    assert executor.submit(100, []) is None  # closed


def test_servicer_shutdown_drains_tts_pool():
    servicer = _servicer(None)
    servicer.shutdown()
    assert servicer._tts_persistence.submit(pb2.TTSRequest(session_id="s"), []) is None
