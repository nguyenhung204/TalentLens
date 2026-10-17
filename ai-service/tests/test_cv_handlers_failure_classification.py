"""H4: CV/JD handlers retry transient failures instead of publishing *.failed,
and a failed publish never re-runs the LLM pipeline."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import psycopg2
import pytest

from cv_analysis.groq_client import FailureClassification, GroqLLMClientError
from extraction.cv_extractor import CVSourceUnavailableError
from messaging.errors import PermanentMessageError
from messaging.handlers.cv_analysis import (
    handle_cv_processed_for_analysis,
    handle_jd_match_requested,
)
from messaging.handlers.cv_uploaded import CvUploadHandlerError, handle_cv_uploaded
from messaging.outcomes import PENDING_OUTCOMES
from tests.fakes import FakeDbConnection

CV_PAYLOAD = {"userId": "u1", "fileId": "f1", "structuredData": {"skills": ["python"]}}


@pytest.fixture(autouse=True)
def _clear_pending():
    PENDING_OUTCOMES.clear()
    yield
    PENDING_OUTCOMES.clear()


def _analysis_result():
    return SimpleNamespace(
        analysis_confidence=0.9,
        hr_briefing=None,
        job_match_report=None,
        analysis_duration_ms=10,
    )


def _service(**kw):
    service = MagicMock()
    service.last_failure_reason = None
    for k, v in kw.items():
        setattr(service, k, v)
    return service


def test_structured_data_cached_through_the_shared_pool():
    conn = FakeDbConnection()
    service = _service()
    service.analyze_sync.return_value = _analysis_result()
    with patch("messaging.handlers.cv_analysis.pooled_connection", conn.factory()):
        handle_cv_processed_for_analysis(
            CV_PAYLOAD, "evt-1", cv_analysis_service=service, kafka_producer=MagicMock()
        )
    assert conn.statements("INSERT INTO cv_structured_data")
    assert conn.commits >= 1


def test_db_outage_while_caching_is_retryable():
    conn = FakeDbConnection()
    service = _service()
    with patch(
        "messaging.handlers.cv_analysis.pooled_connection",
        conn.factory(psycopg2.OperationalError("db down")),
    ):
        with pytest.raises(psycopg2.OperationalError):
            handle_cv_processed_for_analysis(
                CV_PAYLOAD, "evt-2", cv_analysis_service=service, kafka_producer=MagicMock()
            )
    service.analyze_sync.assert_not_called()


def test_llm_rate_limit_is_raised_not_published_as_failed():
    producer = MagicMock()
    service = _service()
    service.analyze_sync.side_effect = GroqLLMClientError(
        "429", classification=FailureClassification.RATE_LIMIT_EXHAUSTED
    )
    with pytest.raises(GroqLLMClientError):
        handle_cv_processed_for_analysis(
            CV_PAYLOAD, "evt-3", cv_analysis_service=service, kafka_producer=producer
        )
    producer.publish.assert_not_called()


def test_content_failure_still_publishes_analysis_failed():
    producer = MagicMock()
    service = _service(last_failure_reason="invalid_response")
    service.analyze_sync.side_effect = ValueError("unparseable CV")
    handle_cv_processed_for_analysis(
        CV_PAYLOAD, "evt-4", cv_analysis_service=service, kafka_producer=producer
    )
    kwargs = producer.publish.call_args.kwargs
    assert kwargs["topic"] == "cv.analysis.failed"
    assert kwargs["payload"]["failureReason"] == "invalid_response"


def test_failed_publish_is_retried_without_rerunning_analysis():
    producer = MagicMock()
    producer.publish.side_effect = [RuntimeError("kafka down"), None]
    service = _service()
    service.analyze_sync.return_value = _analysis_result()

    with pytest.raises(RuntimeError):
        handle_cv_processed_for_analysis(
            CV_PAYLOAD, "evt-5", cv_analysis_service=service, kafka_producer=producer
        )
    handle_cv_processed_for_analysis(
        CV_PAYLOAD, "evt-5", cv_analysis_service=service, kafka_producer=producer
    )

    assert service.analyze_sync.call_count == 1  # LLM pipeline ran once
    assert producer.publish.call_count == 2
    assert producer.publish.call_args.kwargs["topic"] == "cv.analysis.completed"


def test_invalid_cv_processed_payload_is_permanent():
    with pytest.raises(PermanentMessageError):
        handle_cv_processed_for_analysis(
            {"userId": "u1"}, "evt-6", cv_analysis_service=_service(), kafka_producer=MagicMock()
        )


def test_jd_match_db_write_failure_retries_only_the_write():
    service = _service()
    service._groq_client = MagicMock()
    result = SimpleNamespace(
        overall_score=SimpleNamespace(score=70),
        skills_score=SimpleNamespace(score=60),
        level_match=SimpleNamespace(is_match=True, detected_level="mid"),
    )
    read_conn = FakeDbConnection(rows=[({"skills": ["go"]},)])
    write_calls = {"n": 0}

    def factory():
        write_calls["n"] += 1
        if write_calls["n"] == 1:
            return read_conn.factory()()
        if write_calls["n"] == 2:
            return FakeDbConnection().factory(psycopg2.OperationalError("db down"))()
        return FakeDbConnection().factory()()

    payload = {"userId": "u1", "fileId": "f1", "mode": "by_jd_text", "jdText": "Go dev"}
    producer = MagicMock()
    with (
        patch("messaging.handlers.cv_analysis.pooled_connection", factory),
        patch("cv_analysis.application.CVAnalysisServiceV2") as v2_cls,
        patch("messaging.handlers.cv_analysis.asdict", return_value={}),
    ):
        v2_cls.return_value.analyze_by_jd_text_sync.return_value = result
        with pytest.raises(psycopg2.OperationalError):
            handle_jd_match_requested(
                payload, "evt-7", cv_analysis_service=service, kafka_producer=producer
            )
        producer.publish.assert_not_called()
        handle_jd_match_requested(
            payload, "evt-7", cv_analysis_service=service, kafka_producer=producer
        )

    assert v2_cls.return_value.analyze_by_jd_text_sync.call_count == 1
    assert producer.publish.call_args.kwargs["topic"] == "cv.jd_match.completed"


def test_jd_match_missing_fields_is_permanent():
    with pytest.raises(PermanentMessageError):
        handle_jd_match_requested(
            {"userId": "u1"}, "evt-8", cv_analysis_service=_service(), kafka_producer=MagicMock()
        )


def test_cv_uploaded_minio_outage_is_retryable():
    extractor = MagicMock()
    extractor.extract.side_effect = CVSourceUnavailableError("minio down")
    with pytest.raises(CvUploadHandlerError):
        handle_cv_uploaded(
            {"userId": "u", "fileId": "f", "minioPath": "p"},
            "evt-9",
            cv_extractor_service=extractor,
            kafka_producer=MagicMock(),
        )


def test_cv_uploaded_corrupt_pdf_is_permanent_and_not_raised():
    extractor = MagicMock()
    extractor.extract.side_effect = ValueError("corrupt pdf")
    producer = MagicMock()
    handle_cv_uploaded(
        {"userId": "u", "fileId": "f", "minioPath": "p"},
        "evt-10",
        cv_extractor_service=extractor,
        kafka_producer=producer,
    )
    producer.publish.assert_not_called()


def test_cv_uploaded_missing_fields_is_permanent():
    with pytest.raises(PermanentMessageError):
        handle_cv_uploaded({"userId": "u"}, "evt-11", cv_extractor_service=MagicMock())
