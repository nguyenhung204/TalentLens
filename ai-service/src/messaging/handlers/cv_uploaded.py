"""Handler for cv.uploaded Kafka events."""

from __future__ import annotations

import logging
from typing import Any

from extraction.cv_extractor import CVSourceUnavailableError
from messaging.errors import PermanentMessageError, is_transient_error
from messaging.outcomes import PENDING_OUTCOMES

logger = logging.getLogger(__name__)


class CvUploadHandlerError(RuntimeError):
    """Transient/infra failure — consumer must NOT mark processed or commit offset."""


def handle_cv_uploaded(
    payload: dict[str, Any],
    event_id: str,
    *,
    cv_extractor_service: Any = None,
    kafka_producer: Any = None,
) -> None:
    """Handle a cv.uploaded event.

    - Missing fields → ``PermanentMessageError`` (dead-lettered).
    - Permanent content failures (corrupt PDF, no extractable text) return
      without raising so the consumer marks the event processed.
    - Infra failures (MinIO unreachable, DB, publish) raise
      ``CvUploadHandlerError`` for retry; a failed ``cv.processed`` publish is
      retried without re-running extraction/OCR.
    """
    user_id = payload.get("userId")
    file_id = payload.get("fileId")
    minio_path = payload.get("minioPath")

    if not all([user_id, file_id, minio_path]):
        raise PermanentMessageError(
            f"cv.uploaded event missing required fields: "
            f"userId={bool(user_id)}, fileId={bool(file_id)}, minioPath={bool(minio_path)}"
        )

    if PENDING_OUTCOMES.resume(event_id):
        return

    logger.info(
        f"Processing cv.uploaded: userId={user_id}, fileId={file_id}, minioPath={minio_path}"
    )

    if cv_extractor_service is None:
        raise CvUploadHandlerError("CVExtractorService not configured, cannot process CV")

    try:
        result = cv_extractor_service.extract(user_id, file_id, minio_path)
    except Exception as e:
        if isinstance(e, CVSourceUnavailableError) or is_transient_error(e):
            raise CvUploadHandlerError(f"CV source unavailable for fileId={file_id}: {e}") from e
        # Content/extraction failures are permanent (corrupt PDF, etc.).
        logger.error(f"CV extraction failed for fileId={file_id}: {e}")
        return

    if not result.success:
        logger.error(f"CV extraction returned error for fileId={file_id}: {result.error}")
        return

    if kafka_producer is None:
        raise CvUploadHandlerError("Kafka producer not configured, cannot publish cv.processed")

    cv_processed_payload = {
        "userId": user_id,
        "fileId": file_id,
        "structuredData": result.structured_data,
    }

    def publish_processed() -> None:
        try:
            kafka_producer.publish(
                topic="cv.processed",
                payload=cv_processed_payload,
                key=user_id,
            )
        except Exception as e:
            raise CvUploadHandlerError(f"Failed to publish cv.processed: {e}") from e

    PENDING_OUTCOMES.complete(event_id, publish_processed)

    logger.info(f"Published cv.processed for fileId={file_id}")
