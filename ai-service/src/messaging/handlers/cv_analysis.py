"""Handlers for CV analysis and JD-match Kafka events."""

from __future__ import annotations

import json
import logging
from typing import Any

logger = logging.getLogger(__name__)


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
        logger.error(
            f"cv.processed event has invalid payload (event_id={event_id}): {error_msg}"
        )
        return

    user_id = payload["userId"]
    file_id = payload["fileId"]
    structured_data = payload["structuredData"]

    logger.info(f"Processing cv.processed for analysis: userId={user_id}, fileId={file_id}")

    try:
        import os

        import psycopg2 as _pg

        _db_config = {
            "host": os.environ.get("DB_HOST", "localhost"),
            "port": int(os.environ.get("DB_PORT", "5432")),
            "dbname": os.environ.get("DB_NAME", "interview_platform"),
            "user": os.environ.get("DB_USER", "interview"),
            "password": os.environ.get("DB_PASSWORD", "interview_secret"),
        }
        _conn = _pg.connect(**_db_config)
        _cursor = _conn.cursor()
        _cursor.execute(
            """INSERT INTO cv_structured_data (file_id, user_id, structured_data)
               VALUES (%s, %s, %s::jsonb)
               ON CONFLICT (file_id) DO UPDATE
               SET structured_data = EXCLUDED.structured_data""",
            (file_id, user_id, json.dumps(structured_data)),
        )
        _conn.commit()
        _conn.close()
    except Exception as e:
        logger.warning(f"Failed to cache structured_data: {e}")

    if cv_analysis_service is None:
        logger.error("CVAnalysisService not configured, cannot analyze CV")
        return

    try:
        result = cv_analysis_service.analyze_sync(user_id, file_id, structured_data)
    except Exception as e:
        failure_reason = cv_analysis_service.last_failure_reason or "llm_error"
        logger.error(f"CV analysis failed for userId={user_id}, fileId={file_id}: {e}")
        if kafka_producer:
            kafka_producer.publish(
                topic="cv.analysis.failed",
                payload={
                    "userId": user_id,
                    "fileId": file_id,
                    "error": str(e),
                    "failureReason": failure_reason,
                },
                key=file_id,
            )
        return

    if kafka_producer:
        kafka_producer.publish(
            topic="cv.analysis.completed",
            payload={
                "userId": user_id,
                "fileId": file_id,
                "analysisConfidence": result.analysis_confidence,
                "hireRecommendation": (
                    result.hr_briefing.hire_recommendation
                    if result.hr_briefing
                    else "interview"
                ),
                "riskFlagCount": (
                    len(result.hr_briefing.risk_flags) if result.hr_briefing else 0
                ),
                "probeCount": (
                    len(result.hr_briefing.interview_probes)
                    if result.hr_briefing
                    else 0
                ),
                "jobMatchScore": (
                    result.job_match_report.overall_job_match_score
                    if result.job_match_report
                    else None
                ),
                "fitScore": (
                    result.hr_briefing.fit_score if result.hr_briefing else None
                ),
                "jdWeaknessCount": (
                    len(result.hr_briefing.jd_weaknesses) if result.hr_briefing else 0
                ),
                "analysisDurationMs": result.analysis_duration_ms,
            },
            key=file_id,
        )

    logger.info(f"CV analysis completed for userId={user_id}, fileId={file_id}")

    # Auto-match against campaign JD when available (no paste step for HR).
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
    import os

    import psycopg2

    db_config = {
        "host": os.environ.get("DB_HOST", "localhost"),
        "port": int(os.environ.get("DB_PORT", "5432")),
        "dbname": os.environ.get("DB_NAME", "interview_platform"),
        "user": os.environ.get("DB_USER", "interview"),
        "password": os.environ.get("DB_PASSWORD", "interview_secret"),
    }
    conn = psycopg2.connect(**db_config)
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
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
            """,
            (file_id, file_id),
        )
        row = cursor.fetchone()
        if not row:
            return None
        text = row[0]
        return text.strip() if isinstance(text, str) and text.strip() else None
    finally:
        conn.close()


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

    from dataclasses import asdict

    import os

    import psycopg2
    from cv_analysis.application import CVAnalysisServiceV2

    groq_client = getattr(cv_analysis_service, "_groq_client", None)
    if groq_client is None:
        logger.warning("No groq client for auto JD match")
        return

    v2_service = CVAnalysisServiceV2(groq_client)
    result = v2_service.analyze_by_jd_text_sync(structured_data, jd_text, "en")
    result_dict = asdict(result)

    db_config = {
        "host": os.environ.get("DB_HOST", "localhost"),
        "port": int(os.environ.get("DB_PORT", "5432")),
        "dbname": os.environ.get("DB_NAME", "interview_platform"),
        "user": os.environ.get("DB_USER", "interview"),
        "password": os.environ.get("DB_PASSWORD", "interview_secret"),
    }
    conn = psycopg2.connect(**db_config)
    try:
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO cv_jd_match_results
               (user_id, file_id, mode, match_result, language)
               VALUES (%s, %s, %s, %s::jsonb, %s)
               ON CONFLICT (file_id, user_id)
               DO UPDATE SET match_result = EXCLUDED.match_result,
                             mode = EXCLUDED.mode,
                             language = EXCLUDED.language,
                             created_at = NOW()""",
            (user_id, file_id, "by_jd_text", json.dumps(result_dict), "en"),
        )
        # Patch stored analysis briefing so HR sees JD fit without re-paste.
        score = int(result.overall_score.score)
        cursor.execute(
            """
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
            """,
            (
                score,
                f"JD fit score {score}/100 from campaign job description.",
                file_id,
                user_id,
            ),
        )
        # Prefer interview/advance/hold labels based on score when no critical risks.
        if score >= 80:
            cursor.execute(
                """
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
                """,
                (file_id, user_id),
            )
        conn.commit()
    finally:
        conn.close()

    if kafka_producer:
        kafka_producer.publish(
            topic="cv.jd_match.completed",
            payload={
                "userId": user_id,
                "fileId": file_id,
                "mode": "by_jd_text",
                "overallMatchScore": result.overall_score.score,
                "skillsMatchScore": result.skills_score.score,
                "levelMatch": result.level_match.is_match,
                "detectedLevel": result.level_match.detected_level,
                "source": "campaign_auto",
            },
            key=file_id,
        )

    logger.info(
        f"Auto campaign JD match done: fileId={file_id}, score={result.overall_score.score}"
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
        logger.error(
            f"cv.jd_match.requested missing required fields: "
            f"userId={user_id}, fileId={file_id}, mode={mode}"
        )
        return

    logger.info(
        f"Processing cv.jd_match.requested: userId={user_id}, fileId={file_id}, mode={mode}"
    )

    if cv_analysis_service is None:
        logger.error("CVAnalysisService not configured for JD match")
        return

    try:
        import os

        import psycopg2

        db_config = {
            "host": os.environ.get("DB_HOST", "localhost"),
            "port": int(os.environ.get("DB_PORT", "5432")),
            "dbname": os.environ.get("DB_NAME", "interview_platform"),
            "user": os.environ.get("DB_USER", "interview"),
            "password": os.environ.get("DB_PASSWORD", "interview_secret"),
        }

        conn = psycopg2.connect(**db_config)
        cursor = conn.cursor()
        cursor.execute(
            "SELECT structured_data FROM cv_structured_data WHERE file_id = %s",
            (file_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if not row:
            logger.error(f"No structured data found for fileId={file_id}")
            return

        structured_data = row[0]
        if isinstance(structured_data, str):
            structured_data = json.loads(structured_data)

        from dataclasses import asdict

        from cv_analysis.application import CVAnalysisServiceV2

        groq_client = cv_analysis_service._groq_client
        v2_service = CVAnalysisServiceV2(groq_client)

        if mode == "by_title":
            logger.error(
                f"cv.jd_match.requested mode 'by_title' is no longer supported "
                f"(fileId={file_id}) — use 'by_jd_text' with pasted JD text"
            )
            if kafka_producer:
                kafka_producer.publish(
                    topic="cv.jd_match.failed",
                    payload={
                        "userId": user_id,
                        "fileId": file_id,
                        "mode": mode,
                        "error": "Mode 'by_title' has been removed — pass mode 'by_jd_text' with jdText.",
                    },
                    key=file_id,
                )
            return
        elif mode == "by_jd_text":
            jd_text = payload.get("jdText", "")
            if not jd_text:
                logger.error("by_jd_text mode requires jdText in payload")
                return
            result = v2_service.analyze_by_jd_text_sync(structured_data, jd_text, language)
        else:
            logger.error(f"Unknown JD match mode: {mode}")
            return

        result_dict = asdict(result)
        conn = psycopg2.connect(**db_config)
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO cv_jd_match_results
               (user_id, file_id, mode, match_result, language)
               VALUES (%s, %s, %s, %s::jsonb, %s)
               ON CONFLICT (file_id, user_id)
               DO UPDATE SET match_result = EXCLUDED.match_result,
                             mode = EXCLUDED.mode,
                             language = EXCLUDED.language,
                             created_at = NOW()""",
            (user_id, file_id, mode, json.dumps(result_dict), language),
        )
        conn.commit()
        conn.close()

        if kafka_producer:
            kafka_producer.publish(
                topic="cv.jd_match.completed",
                payload={
                    "userId": user_id,
                    "fileId": file_id,
                    "mode": mode,
                    "overallMatchScore": result.overall_score.score,
                    "skillsMatchScore": result.skills_score.score,
                    "levelMatch": result.level_match.is_match,
                    "detectedLevel": result.level_match.detected_level,
                },
                key=file_id,
            )

        logger.info(
            f"JD match completed: userId={user_id}, fileId={file_id}, "
            f"mode={mode}, score={result.overall_score.score}"
        )

    except Exception as e:
        logger.error(
            f"JD match failed: userId={user_id}, fileId={file_id}: {e}",
            exc_info=True,
        )
        if kafka_producer:
            kafka_producer.publish(
                topic="cv.jd_match.failed",
                payload={
                    "userId": user_id,
                    "fileId": file_id,
                    "mode": mode,
                    "error": str(e),
                },
                key=file_id,
            )
