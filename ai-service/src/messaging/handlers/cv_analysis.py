"""Handlers for CV analysis and JD-match Kafka events.

Failure contract (see :mod:`messaging.errors`):

- invalid payload → :class:`PermanentMessageError` (dead-lettered now);
- transient infrastructure / LLM failures (DB, Kafka, Groq 429 / timeout /
  lane saturated) → re-raised so the consumer retries, then dead-letters;
- content failures (analysis cannot succeed for this CV) → ``*.failed`` event.

The result / ``*.failed`` publish (and the JD-match DB write) runs as a
finish step through :data:`PENDING_OUTCOMES`, so a publish failure retries
only the publish, never the LLM pipeline.

Database access goes through the shared pool (``pooled_connection``), which
honours ``DATABASE_URL`` and the DB_* variables.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict
from typing import Any

from infrastructure.db_pool import pooled_connection
from messaging.errors import PermanentMessageError, is_transient_error
from messaging.outcomes import PENDING_OUTCOMES

logger = logging.getLogger(__name__)

DEFAULT_FAILURE_REASON = "llm_error"
JD_MATCH_MODE_BY_TEXT = "by_jd_text"
JD_MATCH_MODE_BY_TITLE_REMOVED = "by_title"
AUTO_MATCH_LANGUAGE = "en"
# Campaign JD fit at or above this score upgrades the briefing to "advance"
# (unless the analysis already said reject/hold).
AUTO_MATCH_ADVANCE_SCORE = 80

_CAMPAIGN_JD_TEXT_SQL = """
    SELECT jd.description_text
    FROM campaign_candidates cc
    JOIN campaigns c ON c.id = cc.campaign_id
    JOIN job_descriptions jd ON jd.id = c.job_description_id
    WHERE cc.cv_document_id = %s
      AND COALESCE(TRIM(jd.description_text), '') <> ''
    UNION ALL
    SELECT jd.description_text
    FROM cv_import_items i
    JOIN campaigns c ON c.id = i.campaign_id
    JOIN job_descriptions jd ON jd.id = c.job_description_id
    WHERE i.cv_document_id = %s
      AND COALESCE(TRIM(jd.description_text), '') <> ''
    LIMIT 1
"""

_UPSERT_JD_MATCH_SQL = """INSERT INTO cv_jd_match_results
   (user_id, file_id, mode, match_result, language)
   VALUES (%s, %s, %s, %s::jsonb, %s)
   ON CONFLICT (file_id, user_id)
   DO UPDATE SET match_result = EXCLUDED.match_result,
                 mode = EXCLUDED.mode,
                 language = EXCLUDED.language,
                 created_at = NOW()"""

_PATCH_BRIEFING_FIT_SQL = """
    UPDATE cv_analysis_results
    SET analysis_data = jsonb_set(
      jsonb_set(
        COALESCE(analysis_data, '{}'::jsonb),
        '{hr_briefing,fit_score}',
        to_jsonb(%s::int),
        true
      ),
      '{hr_briefing,recommendation_rationale}',
      to_jsonb(%s::text),
      true
    )
    WHERE file_id = %s AND user_id = %s
"""

_PATCH_BRIEFING_ADVANCE_SQL = """
    UPDATE cv_analysis_results
    SET analysis_data = jsonb_set(
      analysis_data,
      '{hr_briefing,hire_recommendation}',
      '"advance"'::jsonb,
      true
    )
    WHERE file_id = %s AND user_id = %s
      AND COALESCE(analysis_data->'hr_briefing'->>'hire_recommendation', '')
          NOT IN ('reject', 'hold')
"""


def _publish(kafka_producer: Any, topic: str, payload: dict[str, Any], key: str) -> None:
    if kafka_producer:
        kafka_producer.publish(topic=topic, payload=payload, key=key)


def _cache_structured_data(file_id: str, user_id: str, structured_data: dict[str, Any]) -> None:
    """Persist structured CV data (read later by JD-match requests)."""
    try:
        with pooled_connection() as conn:
            with conn.cursor() as cursor:
                cursor.execute(
                    """INSERT INTO cv_structured_data (file_id, user_id, structured_data)
                       VALUES (%s, %s, %s::jsonb)
                       ON CONFLICT (file_id) DO UPDATE
                       SET structured_data = EXCLUDED.structured_data""",
                    (file_id, user_id, json.dumps(structured_data)),
                )
            conn.commit()
    except Exception as e:
        if is_transient_error(e):
            raise
        logger.warning(f"Failed to cache structured_data for fileId={file_id}: {e}")


def _completed_payload(user_id: str, file_id: str, result: Any) -> dict[str, Any]:
    briefing = result.hr_briefing
    return {
        "userId": user_id,
        "fileId": file_id,
        "analysisConfidence": result.analysis_confidence,
        "hireRecommendation": briefing.hire_recommendation if briefing else "interview",
        "riskFlagCount": len(briefing.risk_flags) if briefing else 0,
        "probeCount": len(briefing.interview_probes) if briefing else 0,
        "jobMatchScore": (
            result.job_match_report.overall_job_match_score
            if result.job_match_report
            else None
        ),
        "fitScore": briefing.fit_score if briefing else None,
        "jdWeaknessCount": len(briefing.jd_weaknesses) if briefing else 0,
        "analysisDurationMs": result.analysis_duration_ms,
    }


def handle_cv_processed_for_analysis(
    payload: dict[str, Any],
    event_id: str,
    *,
    cv_analysis_service: Any = None,
    kafka_producer: Any = None,
) -> None:
    """Handle a cv.processed event to trigger CV analysis.

    Validates the payload and delegates to CVAnalysisService for
    the full analysis pipeline.
    """
    from cv_analysis.application import CVAnalysisService

    is_valid, error_msg = CVAnalysisService.validate_cv_processed_payload(payload)
    if not is_valid:
        raise PermanentMessageError(f"invalid cv.processed payload: {error_msg}")

    if PENDING_OUTCOMES.resume(event_id):
        return

    user_id = payload["userId"]
    file_id = payload["fileId"]
    structured_data = payload["structuredData"]

    logger.info(f"Processing cv.processed for analysis: userId={user_id}, fileId={file_id}")

    _cache_structured_data(file_id, user_id, structured_data)

    if cv_analysis_service is None:
        logger.error("CVAnalysisService not configured, cannot analyze CV")
        return

    try:
        result = cv_analysis_service.analyze_sync(user_id, file_id, structured_data)
    except Exception as e:
        if is_transient_error(e):
            logger.warning(
                f"CV analysis hit a transient failure for fileId={file_id}; will retry: {e}"
            )
            raise
        failure_reason = cv_analysis_service.last_failure_reason or DEFAULT_FAILURE_REASON
        logger.error(f"CV analysis failed for userId={user_id}, fileId={file_id}: {e}")
        failed_payload = {
            "userId": user_id,
            "fileId": file_id,
            "error": str(e),
            "failureReason": failure_reason,
        }
        PENDING_OUTCOMES.complete(
            event_id,
            lambda: _publish(kafka_producer, "cv.analysis.failed", failed_payload, file_id),
        )
        return

    completed_payload = _completed_payload(user_id, file_id, result)
    PENDING_OUTCOMES.complete(
        event_id,
        lambda: _publish(kafka_producer, "cv.analysis.completed", completed_payload, file_id),
    )

    logger.info(f"CV analysis completed for userId={user_id}, fileId={file_id}")

    # Auto-match against campaign JD when available (no paste step for HR).
    # Best-effort enrichment: the analysis itself is already published.
    try:
        _auto_match_campaign_jd(
            user_id=user_id,
            file_id=file_id,
            structured_data=structured_data,
            cv_analysis_service=cv_analysis_service,
            kafka_producer=kafka_producer,
        )
    except Exception as e:
        logger.warning(
            f"Auto campaign JD match skipped for fileId={file_id}: {e}",
            exc_info=True,
        )


def _lookup_campaign_jd_text(file_id: str) -> str | None:
    """Return campaign JD text linked to this CV, if any."""
    with pooled_connection() as conn:
        with conn.cursor() as cursor:
            cursor.execute(_CAMPAIGN_JD_TEXT_SQL, (file_id, file_id))
            row = cursor.fetchone()
    if not row:
        return None
    text = row[0]
    return text.strip() if isinstance(text, str) and text.strip() else None


def _store_campaign_jd_match(user_id: str, file_id: str, result: Any) -> None:
    score = int(result.overall_score.score)
    with pooled_connection() as conn:
        with conn.cursor() as cursor:
            cursor.execute(
                _UPSERT_JD_MATCH_SQL,
                (
                    user_id,
                    file_id,
                    JD_MATCH_MODE_BY_TEXT,
                    json.dumps(asdict(result)),
                    AUTO_MATCH_LANGUAGE,
                ),
            )
            # Patch stored analysis briefing so HR sees JD fit without re-paste.
            cursor.execute(
                _PATCH_BRIEFING_FIT_SQL,
                (
                    score,
                    f"JD fit score {score}/100 from campaign job description.",
                    file_id,
                    user_id,
                ),
            )
            if score >= AUTO_MATCH_ADVANCE_SCORE:
                cursor.execute(_PATCH_BRIEFING_ADVANCE_SQL, (file_id, user_id))
        conn.commit()


def _jd_match_completed_payload(
    user_id: str, file_id: str, mode: str, result: Any
) -> dict[str, Any]:
    return {
        "userId": user_id,
        "fileId": file_id,
        "mode": mode,
        "overallMatchScore": result.overall_score.score,
        "skillsMatchScore": result.skills_score.score,
        "levelMatch": result.level_match.is_match,
        "detectedLevel": result.level_match.detected_level,
    }


def _auto_match_campaign_jd(
    *,
    user_id: str,
    file_id: str,
    structured_data: dict[str, Any],
    cv_analysis_service: Any,
    kafka_producer: Any,
) -> None:
    jd_text = _lookup_campaign_jd_text(file_id)
    if not jd_text:
        logger.info(f"No campaign JD for fileId={file_id}; skip auto JD match")
        return

    from cv_analysis.application import CVAnalysisServiceV2

    groq_client = getattr(cv_analysis_service, "_groq_client", None)
    if groq_client is None:
        logger.warning("No groq client for auto JD match")
        return

    v2_service = CVAnalysisServiceV2(groq_client)
    result = v2_service.analyze_by_jd_text_sync(structured_data, jd_text, AUTO_MATCH_LANGUAGE)
    _store_campaign_jd_match(user_id, file_id, result)

    _publish(
        kafka_producer,
        "cv.jd_match.completed",
        {
            **_jd_match_completed_payload(user_id, file_id, JD_MATCH_MODE_BY_TEXT, result),
            "source": "campaign_auto",
        },
        file_id,
    )

    logger.info(
        f"Auto campaign JD match done: fileId={file_id}, score={result.overall_score.score}"
    )


def _load_structured_data(file_id: str) -> dict[str, Any] | None:
    with pooled_connection() as conn:
        with conn.cursor() as cursor:
            cursor.execute(
                "SELECT structured_data FROM cv_structured_data WHERE file_id = %s",
                (file_id,),
            )
            row = cursor.fetchone()
    if not row:
        return None
    structured_data = row[0]
    if isinstance(structured_data, str):
        structured_data = json.loads(structured_data)
    return structured_data


def _store_jd_match(user_id: str, file_id: str, mode: str, language: str, result: Any) -> None:
    with pooled_connection() as conn:
        with conn.cursor() as cursor:
            cursor.execute(
                _UPSERT_JD_MATCH_SQL,
                (user_id, file_id, mode, json.dumps(asdict(result)), language),
            )
        conn.commit()


RETRIES_EXHAUSTED_REASON = "transient_retries_exhausted"


def publish_retries_exhausted(
    topic: str,
    payload: Any,
    error: BaseException,
    *,
    cv_analysis_service: Any = None,
    kafka_producer: Any = None,
) -> None:
    """Final ``*.failed`` event once transient retries ran out (record DLQ'd).

    Without it HR would see the CV stuck "processing": the DLQ copy is for
    operators, the failed event is for the product.
    """
    if not isinstance(payload, dict):
        return
    user_id, file_id = payload.get("userId"), payload.get("fileId")
    if not user_id or not file_id:
        return
    if topic == "cv.processed":
        reason = getattr(cv_analysis_service, "last_failure_reason", None)
        _publish(
            kafka_producer,
            "cv.analysis.failed",
            {
                "userId": user_id,
                "fileId": file_id,
                "error": str(error),
                "failureReason": reason if isinstance(reason, str) and reason else RETRIES_EXHAUSTED_REASON,
            },
            file_id,
        )
    elif topic == "cv.jd_match.requested":
        _publish(
            kafka_producer,
            "cv.jd_match.failed",
            {"userId": user_id, "fileId": file_id, "mode": payload.get("mode"), "error": str(error)},
            file_id,
        )


def handle_jd_match_requested(
    payload: dict[str, Any],
    event_id: str,
    *,
    cv_analysis_service: Any = None,
    kafka_producer: Any = None,
) -> None:
    """Handle a cv.jd_match.requested event.

    Supports pasted-JD matching only:
    - by_jd_text: Match CV against actual JD text

    The by_title mode (match-CV-by-position) has been removed — requests
    for it are rejected with a clear cv.jd_match.failed event.
    """
    user_id = payload.get("userId")
    file_id = payload.get("fileId")
    mode = payload.get("mode")
    language = payload.get("language", "en")

    if not all([user_id, file_id, mode]):
        raise PermanentMessageError(
            f"cv.jd_match.requested missing required fields: "
            f"userId={bool(user_id)}, fileId={bool(file_id)}, mode={bool(mode)}"
        )

    logger.info(
        f"Processing cv.jd_match.requested: userId={user_id}, fileId={file_id}, mode={mode}"
    )

    if cv_analysis_service is None:
        logger.error("CVAnalysisService not configured for JD match")
        return

    def failed(error: str) -> dict[str, Any]:
        return {"userId": user_id, "fileId": file_id, "mode": mode, "error": error}

    if mode == JD_MATCH_MODE_BY_TITLE_REMOVED:
        logger.error(
            f"cv.jd_match.requested mode 'by_title' is no longer supported "
            f"(fileId={file_id}) — use 'by_jd_text' with pasted JD text"
        )
        _publish(
            kafka_producer,
            "cv.jd_match.failed",
            failed("Mode 'by_title' has been removed — pass mode 'by_jd_text' with jdText."),
            file_id,
        )
        return
    if mode != JD_MATCH_MODE_BY_TEXT:
        raise PermanentMessageError(f"Unknown JD match mode: {mode}")
    jd_text = payload.get("jdText", "")
    if not jd_text:
        raise PermanentMessageError("by_jd_text mode requires jdText in payload")

    if PENDING_OUTCOMES.resume(event_id):
        return

    structured_data = _load_structured_data(file_id)  # transient DB errors propagate
    if not structured_data:
        logger.error(f"No structured data found for fileId={file_id}")
        return

    from cv_analysis.application import CVAnalysisServiceV2

    v2_service = CVAnalysisServiceV2(cv_analysis_service._groq_client)
    try:
        result = v2_service.analyze_by_jd_text_sync(structured_data, jd_text, language)
    except Exception as e:
        if is_transient_error(e):
            logger.warning(f"JD match hit a transient failure for fileId={file_id}; will retry: {e}")
            raise
        logger.error(f"JD match failed: userId={user_id}, fileId={file_id}: {e}", exc_info=True)
        failed_payload = failed(str(e))
        PENDING_OUTCOMES.complete(
            event_id,
            lambda: _publish(kafka_producer, "cv.jd_match.failed", failed_payload, file_id),
        )
        return

    def finish() -> None:
        try:
            _store_jd_match(user_id, file_id, mode, language, result)
        except Exception as e:
            if is_transient_error(e):
                raise
            logger.error(f"Storing JD match failed for fileId={file_id}: {e}", exc_info=True)
            _publish(kafka_producer, "cv.jd_match.failed", failed(str(e)), file_id)
            return
        _publish(
            kafka_producer,
            "cv.jd_match.completed",
            _jd_match_completed_payload(user_id, file_id, mode, result),
            file_id,
        )

    PENDING_OUTCOMES.complete(event_id, finish)

    logger.info(
        f"JD match completed: userId={user_id}, fileId={file_id}, "
        f"mode={mode}, score={result.overall_score.score}"
    )
