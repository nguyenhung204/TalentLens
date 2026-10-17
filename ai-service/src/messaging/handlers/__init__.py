"""Kafka event handlers for the AI Service consumer."""

from messaging.handlers.cv_analysis import (
    handle_cv_processed_for_analysis,
    handle_jd_match_requested,
    publish_retries_exhausted,
)
from messaging.handlers.cv_uploaded import handle_cv_uploaded
from messaging.handlers.jd_created import handle_job_description_created

__all__ = [
    "handle_cv_uploaded",
    "handle_job_description_created",
    "handle_cv_processed_for_analysis",
    "handle_jd_match_requested",
    "publish_retries_exhausted",
]
