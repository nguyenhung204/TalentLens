"""Kafka consumer for the AI Service.

Subscribes to cv.uploaded, job_description.created, cv.processed, and cv.jd_match.requested topics,
processes events with idempotent handling, and publishes results.

Consumer group: ai-service-consumer
Topics: cv.uploaded, job_description.created, cv.processed, cv.jd_match.requested

Event flow:
- cv.uploaded → download PDF from MinIO → extract text → publish cv.processed
- job_description.created → analyze text → publish job_description.analyzed
- cv.processed → validate payload → trigger CV analysis → publish cv.analysis.completed
- cv.jd_match.requested → match CV to JD → publish cv.jd_match.completed
"""

from __future__ import annotations

import json
import logging
import threading
import time
from typing import Any, Optional

from kafka import KafkaConsumer as KafkaConsumerClient
from kafka.errors import KafkaError

from infrastructure.idempotent_store import IdempotentStore
from tracing import extract_context_from_kafka_headers, start_span

logger = logging.getLogger(__name__)

# Topics to subscribe to
TOPICS = ["cv.uploaded", "job_description.created", "cv.processed", "cv.jd_match.requested"]

# Consumer group ID
CONSUMER_GROUP_ID = "ai-service-consumer"


class AIKafkaConsumer:
    """Kafka consumer for the AI Service.

    Handles cv.uploaded and job_description.created events with
    idempotent processing to handle Kafka's at-least-once delivery.

    The consumer runs in a background thread and delegates event
    processing to registered handler methods.
    """

    def __init__(
        self,
        brokers: str = "kafka:9092",
        group_id: str = CONSUMER_GROUP_ID,
        topics: Optional[list[str]] = None,
        idempotent_store: Optional[IdempotentStore] = None,
        cv_extractor_service: Any = None,
        jd_analyzer_service: Any = None,
        kafka_producer: Any = None,
        cv_analysis_service: Any = None,
    ) -> None:
        """Initialize the Kafka consumer.

        Args:
            brokers: Comma-separated list of Kafka broker addresses.
            group_id: Kafka consumer group ID.
            topics: List of topics to subscribe to.
            idempotent_store: Store for tracking processed event IDs.
            cv_extractor_service: Service for extracting text from CVs.
            jd_analyzer_service: Service for analyzing job descriptions.
            kafka_producer: Producer for publishing result events.
            cv_analysis_service: Service for CV analysis orchestration.
        """
        self._brokers = brokers
        self._group_id = group_id
        self._topics = topics or TOPICS
        self._idempotent_store = idempotent_store or IdempotentStore()
        self._cv_extractor_service = cv_extractor_service
        self._jd_analyzer_service = jd_analyzer_service
        self._kafka_producer = kafka_producer
        self._cv_analysis_service = cv_analysis_service
        self._consumer: Optional[KafkaConsumerClient] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False

    def start(self) -> None:
        """Start the Kafka consumer in a background thread."""
        if self._running:
            return

        self._idempotent_store.start()
        self._running = True
        self._thread = threading.Thread(
            target=self._consume_loop,
            daemon=True,
            name="kafka-consumer-ai-service",
        )
        self._thread.start()
        logger.info(
            f"AI Service Kafka consumer started (group={self._group_id}, topics={self._topics})"
        )

    def stop(self) -> None:
        """Stop the Kafka consumer and background thread."""
        self._running = False
        if self._consumer:
            self._consumer.close()
            self._consumer = None
        if self._thread:
            self._thread.join(timeout=10.0)
            self._thread = None
        self._idempotent_store.stop()
        logger.info("AI Service Kafka consumer stopped")

    def shutdown(self) -> None:
        """Alias for stop() to match ServiceRegistry shutdown convention."""
        self.stop()

    def _create_consumer(self) -> KafkaConsumerClient:
        """Create and configure the KafkaConsumer instance."""
        broker_list = [b.strip() for b in self._brokers.split(",")]
        return KafkaConsumerClient(
            *self._topics,
            bootstrap_servers=broker_list,
            group_id=self._group_id,
            auto_offset_reset="earliest",
            enable_auto_commit=True,
            auto_commit_interval_ms=5000,
            value_deserializer=lambda m: json.loads(m.decode("utf-8")),
            consumer_timeout_ms=1000,
        )

    def _consume_loop(self) -> None:
        """Main consumption loop running in background thread."""
        while self._running:
            try:
                self._consumer = self._create_consumer()
                logger.info(f"Kafka consumer connected to topics: {self._topics}")

                while self._running:
                    # Poll for messages (with timeout for shutdown responsiveness)
                    message_batch = self._consumer.poll(timeout_ms=1000)
                    for topic_partition, messages in message_batch.items():
                        for message in messages:
                            if not self._running:
                                break
                            self._process_message(message)

            except KafkaError as e:
                logger.error(f"Kafka consumer error: {e}")
                if self._running:
                    # Reconnect after a delay
                    time.sleep(5)
            except Exception as e:
                logger.error(f"Unexpected error in Kafka consumer: {e}", exc_info=True)
                if self._running:
                    time.sleep(5)
            finally:
                if self._consumer:
                    try:
                        self._consumer.close()
                    except Exception:
                        pass
                    self._consumer = None

    def _process_message(self, message: Any) -> None:
        """Process a single Kafka message with idempotent handling.

        Extracts the event_id from message headers, checks the idempotent store,
        and delegates to the appropriate handler if not already processed.

        Args:
            message: The Kafka consumer record.
        """
        # Extract event_id from headers
        event_id = self._extract_event_id(message)
        if event_id is None:
            logger.warning(f"Message on {message.topic} missing event_id header, skipping")
            return

        # Idempotent check: skip if already processed
        if self._idempotent_store.contains(event_id):
            logger.debug(f"Skipping duplicate event: {event_id}")
            return

        # Extract trace context from Kafka headers for distributed tracing
        headers = message.headers or []
        parent_context = extract_context_from_kafka_headers(headers)

        topic = message.topic
        payload = message.value

        try:
            # Create tracing span if tracing is initialized
            span = None
            try:
                span = start_span(
                    name=f"kafka.consume.{topic}",
                    parent_context=parent_context,
                    attributes={"messaging.topic": topic, "messaging.event_id": event_id},
                )
            except RuntimeError:
                # Tracing not initialized, continue without span
                pass

            if span is not None:
                with span:
                    if topic == "cv.uploaded":
                        self._handle_cv_uploaded(payload, event_id)
                    elif topic == "job_description.created":
                        self._handle_job_description_created(payload, event_id)
                    elif topic == "cv.processed":
                        self._handle_cv_processed_for_analysis(payload, event_id)
                    elif topic == "cv.jd_match.requested":
                        self._handle_jd_match_requested(payload, event_id)
                    else:
                        logger.warning(f"Unknown topic: {topic}")
            else:
                if topic == "cv.uploaded":
                    self._handle_cv_uploaded(payload, event_id)
                elif topic == "job_description.created":
                    self._handle_job_description_created(payload, event_id)
                elif topic == "cv.processed":
                    self._handle_cv_processed_for_analysis(payload, event_id)
                elif topic == "cv.jd_match.requested":
                    self._handle_jd_match_requested(payload, event_id)
                else:
                    logger.warning(f"Unknown topic: {topic}")

            # Mark as processed after successful handling
            self._idempotent_store.mark_processed(event_id)

        except Exception as e:
            logger.error(
                f"Error processing event {event_id} from {topic}: {e}",
                exc_info=True,
            )
            # Don't mark as processed — will be retried on next delivery

    def _extract_event_id(self, message: Any) -> Optional[str]:
        """Extract event_id from Kafka message headers.

        The event_id is set by the Outbox Relay Worker as a message header.

        Args:
            message: The Kafka consumer record.

        Returns:
            The event_id string, or None if not found.
        """
        headers = message.headers or []
        for key, value in headers:
            if key == "event_id":
                if isinstance(value, bytes):
                    return value.decode("utf-8")
                return str(value)
        return None

    def _handle_cv_uploaded(self, payload: dict[str, Any], event_id: str) -> None:
        """Handle a cv.uploaded event.

        Flow:
        1. Get userId, fileId, and minioPath from payload
        2. Extract text via CVExtractorService (handles MinIO download internally)
        3. Publish cv.processed event

        Args:
            payload: The event payload containing userId, fileId, minioPath.
            event_id: The unique event identifier.
        """
        user_id = payload.get("userId")
        file_id = payload.get("fileId")
        minio_path = payload.get("minioPath")

        if not all([user_id, file_id, minio_path]):
            logger.error(
                f"cv.uploaded event missing required fields: "
                f"userId={user_id}, fileId={file_id}, minioPath={minio_path}"
            )
            return

        logger.info(
            f"Processing cv.uploaded: userId={user_id}, fileId={file_id}, minioPath={minio_path}"
        )

        # Extract text via CVExtractorService (handles MinIO download internally)
        if self._cv_extractor_service is None:
            logger.error("CVExtractorService not configured, cannot process CV")
            return

        try:
            result = self._cv_extractor_service.extract(user_id, file_id, minio_path)
        except Exception as e:
            logger.error(f"CV extraction failed for fileId={file_id}: {e}")
            return

        if not result.success:
            logger.error(f"CV extraction returned error for fileId={file_id}: {result.error}")
            return

        # Publish cv.processed event
        if self._kafka_producer is None:
            logger.error("Kafka producer not configured, cannot publish cv.processed")
            return

        cv_processed_payload = {
            "userId": user_id,
            "fileId": file_id,
            "structuredData": result.structured_data,
        }

        self._kafka_producer.publish(
            topic="cv.processed",
            payload=cv_processed_payload,
            key=user_id,
        )

        logger.info(f"Published cv.processed for fileId={file_id}")

    def _handle_job_description_created(self, payload: dict[str, Any], event_id: str) -> None:
        """Handle a job_description.created event.

        Flow:
        1. Get jdId and text from payload
        2. Analyze via JDAnalyzerService
        3. Publish job_description.analyzed event

        Args:
            payload: The event payload containing jdId, text, userId.
            event_id: The unique event identifier.
        """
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

        # Analyze via JDAnalyzerService
        if self._jd_analyzer_service is None:
            logger.error("JDAnalyzerService not configured, cannot analyze JD")
            return

        try:
            result = self._jd_analyzer_service.analyze(jd_id, text)
        except Exception as e:
            logger.error(f"JD analysis failed for jdId={jd_id}: {e}")
            return

        # Publish job_description.analyzed event
        if self._kafka_producer is None:
            logger.error("Kafka producer not configured, cannot publish job_description.analyzed")
            return

        jd_analyzed_payload = {
            "jdId": jd_id,
            "competencies": result.competencies,
            "skills": result.required_skills,
        }

        self._kafka_producer.publish(
            topic="job_description.analyzed",
            payload=jd_analyzed_payload,
            key=jd_id,
        )

        logger.info(f"Published job_description.analyzed for jdId={jd_id}")

    def _handle_cv_processed_for_analysis(self, payload: dict[str, Any], event_id: str) -> None:
        """Handle a cv.processed event to trigger CV analysis.

        Validates the payload and delegates to CVAnalysisService for
        the full analysis pipeline.

        Args:
            payload: The event payload containing userId, fileId, structuredData.
            event_id: The unique event identifier.
        """
        from cv_analysis.service import CVAnalysisService

        # Validate payload structure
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

        # Store structured_data for later JD matching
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

        if self._cv_analysis_service is None:
            logger.error("CVAnalysisService not configured, cannot analyze CV")
            return

        try:
            result = self._cv_analysis_service.analyze_sync(user_id, file_id, structured_data)
        except Exception as e:
            # Unrecoverable failure — publish cv.analysis.failed event
            failure_reason = self._cv_analysis_service.last_failure_reason or "llm_error"
            logger.error(f"CV analysis failed for userId={user_id}, fileId={file_id}: {e}")
            if self._kafka_producer:
                self._kafka_producer.publish(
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

        # Publish cv.analysis.completed event
        if self._kafka_producer:
            self._kafka_producer.publish(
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

    def _handle_jd_match_requested(self, payload: dict[str, Any], event_id: str) -> None:
        """Handle a cv.jd_match.requested event.

        Supports pasted-JD matching only:
        - by_jd_text: Match CV against actual JD text

        The by_title mode (match-CV-by-position) has been removed — requests
        for it are rejected with a clear cv.jd_match.failed event.

        Args:
            payload: Event payload with userId, fileId, mode, and mode-specific fields.
            event_id: The unique event identifier.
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

        if self._cv_analysis_service is None:
            logger.error("CVAnalysisService not configured for JD match")
            return

        try:
            # Get structured data for the CV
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

            # Route to the appropriate analysis mode
            from dataclasses import asdict

            from cv_analysis.service_v2 import CVAnalysisServiceV2

            # Reuse the existing groq client from cv_analysis_service
            groq_client = self._cv_analysis_service._groq_client
            v2_service = CVAnalysisServiceV2(groq_client)

            if mode == "by_title":
                logger.error(
                    f"cv.jd_match.requested mode 'by_title' is no longer supported "
                    f"(fileId={file_id}) — use 'by_jd_text' with pasted JD text"
                )
                if self._kafka_producer:
                    self._kafka_producer.publish(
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

            # Store result in DB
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

            # Publish completion event
            if self._kafka_producer:
                self._kafka_producer.publish(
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
            if self._kafka_producer:
                self._kafka_producer.publish(
                    topic="cv.jd_match.failed",
                    payload={
                        "userId": user_id,
                        "fileId": file_id,
                        "mode": mode,
                        "error": str(e),
                    },
                    key=file_id,
                )
