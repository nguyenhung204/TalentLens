"""Handler for job_description.created Kafka events."""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)


class JdCreatedHandlerError(RuntimeError):
    """Transient/infra failure — consumer must NOT mark processed or commit offset."""


def handle_job_description_created(
    payload: dict[str, Any],
    event_id: str,
    *,
    jd_analyzer_service: Any = None,
    kafka_producer: Any = None,
) -> None:
    """Handle a job_description.created event."""
    jd_id = payload.get("jdId")
    text = payload.get("text")
    user_id = payload.get("userId")

    if not all([jd_id, text]):
        logger.error(
            f"job_description.created event missing required fields: "
            f"jdId={jd_id}, text={'present' if text else 'missing'}"
        )
        return

    logger.info(f"Processing job_description.created: jdId={jd_id}")

    if jd_analyzer_service is None:
        raise JdCreatedHandlerError("JDAnalyzerService not configured, cannot analyze JD")

    try:
        result = jd_analyzer_service.analyze(jd_id, text)
    except Exception as e:
        # Permanent analysis failure — do not retry forever
        logger.error(f"JD analysis failed for jdId={jd_id}: {e}")
        return

    if kafka_producer is None:
        raise JdCreatedHandlerError(
            "Kafka producer not configured, cannot publish job_description.analyzed"
        )

    jd_analyzed_payload = {
        "jdId": jd_id,
        "competencies": result.competencies,
        "skills": result.required_skills,
    }

    try:
        kafka_producer.publish(
            topic="job_description.analyzed",
            payload=jd_analyzed_payload,
            key=jd_id,
        )
    except Exception as e:
        raise JdCreatedHandlerError(f"Failed to publish job_description.analyzed: {e}") from e

    logger.info(f"Published job_description.analyzed for jdId={jd_id}")
