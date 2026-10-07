"""Heuristic offline transcript write-back for interview_qa.answer_text."""

from __future__ import annotations

# Persistence/event boundary for offline answer transcripts.

import json
import logging
import os
import re
import uuid
from typing import Any

from kafka.serializer import Serializer

logger = logging.getLogger(__name__)


class JsonValueSerializer(Serializer):
    """Kafka-python 3.x-compatible JSON value serializer."""

    def serialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: Any,
    ) -> bytes | None:
        del topic, headers
        return json.dumps(data).encode("utf-8") if data is not None else None

_OFFLINE_READY_TOPIC = "stt.offline.ready"
_TOKEN = re.compile(r"[^\wÀ-ỹ]+", re.UNICODE)


def normalize_transcript(text: str) -> str:
    cleaned = (text or "").casefold()
    cleaned = re.sub(r"[^\wÀ-ỹ\s]+", " ", cleaned, flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def token_count(text: str) -> int:
    return len([t for t in _TOKEN.split(normalize_transcript(text)) if len(t) > 1])


def should_prefer_offline(live: str, offline: str) -> bool:
    """Prefer full-WAV offline when non-empty and at least as informative as live."""
    o = (offline or "").strip()
    if not o or re.search(r"\b(?:subscribe|video|like\s*(?:and|&)\s*share)\b", o, re.I):
        return False
    live_text = (live or "").strip()
    if not live_text:
        return True
    offline_tokens, live_tokens = token_count(o), token_count(live_text)
    shared_tokens = set(filter(None, _TOKEN.split(normalize_transcript(o)))) & set(
        filter(None, _TOKEN.split(normalize_transcript(live_text)))
    )
    if live_tokens >= 3 and not shared_tokens:
        return False
    if offline_tokens >= live_tokens:
        return True
    # Offline may be cleaner/shorter but still usable.
    return offline_tokens >= max(3, int(live_tokens * 0.6))


def write_back_answer_text(
    conn,
    *,
    session_id: str,
    question_index: int,
    offline_text: str,
) -> bool:
    """Update interview_qa when offline wins; store live copy under feedback."""
    offline = (offline_text or "").strip()
    if not offline:
        return False
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT qa.id, qa.answer_text, qa.feedback, qa.question_text,
                   COALESCE(candidate.full_name, ''),
                   COALESCE(cv.structured_data::text, ''),
                   COALESCE(jd.description_text, ''),
                   COALESCE(jd.competencies::text, '')
              FROM interview_qa AS qa
              JOIN interview_sessions AS session ON session.id = qa.session_id
              LEFT JOIN candidates AS candidate ON candidate.id = session.candidate_id
              LEFT JOIN cv_documents AS cv ON cv.id = session.cv_document_id
              LEFT JOIN job_descriptions AS jd ON jd.id = session.job_description_id
             WHERE session_id = %s AND question_index = %s
             LIMIT 1
            """,
            (session_id, question_index),
        )
        row = cur.fetchone()
        if not row:
            return False
        qa_id, live_text, feedback = row[0], row[1] or "", row[2]
        question, candidate_name, cv_data, jd_text, competencies = row[3:]
        candidate = offline
        source = "offline"
        confidence: float | None = None
        if not should_prefer_offline(str(live_text), offline):
            from .transcript_adjudication import adjudicate_transcript

            decision = adjudicate_transcript(
                live=str(live_text),
                offline=offline,
                question=str(question or ""),
                candidate_name=str(candidate_name or ""),
                cv_and_jd_context="\n".join(
                    str(value or "") for value in (cv_data, jd_text, competencies)
                ),
            )
            if decision and decision.source in {"offline", "llm_adjudicated"}:
                candidate, source, confidence = (
                    decision.text,
                    decision.source,
                    decision.confidence,
                )
            else:
                candidate = ""
        if not candidate:
            cur.execute(
                """
                UPDATE interview_qa
                   SET feedback = COALESCE(feedback, '{}'::jsonb)
                     || jsonb_build_object(
                          'transcript_source', 'live_kept',
                          'answer_text_offline', %s::text
                        )
                 WHERE id = %s
                """,
                (offline, qa_id),
            )
            conn.commit()
            return False

        fb: dict[str, Any] = {}
        if isinstance(feedback, dict):
            fb = dict(feedback)
        elif isinstance(feedback, str) and feedback.strip():
            try:
                parsed = json.loads(feedback)
                if isinstance(parsed, dict):
                    fb = parsed
            except json.JSONDecodeError:
                fb = {}
        fb["answer_text_live"] = str(live_text or "")
        fb["answer_text_offline"] = offline
        fb["transcript_source"] = source
        if confidence is not None:
            fb["transcript_adjudication"] = {
                "confidence": confidence,
                "mode": "bounded_glossary_repair",
            }
        cur.execute(
            """
            UPDATE interview_qa
               SET answer_text = %s,
                   feedback = COALESCE(feedback, '{}'::jsonb) || %s::jsonb
             WHERE id = %s
            """,
            (candidate, json.dumps(fb), qa_id),
        )
    conn.commit()
    logger.info(
        "Offline write-back session=%s q=%s chars=%d",
        session_id,
        question_index,
        len(offline),
    )
    return True


def mark_offline_attempted(
    conn,
    *,
    session_id: str,
    question_index: int,
    source: str = "offline_failed",
) -> None:
    """Mark a QA row so the Temporal gate does not wait forever."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE interview_qa
               SET feedback = COALESCE(feedback, '{}'::jsonb)
                 || jsonb_build_object('transcript_source', %s::text)
             WHERE session_id = %s
               AND question_index = %s
               AND COALESCE(feedback->>'transcript_source', '') = ''
            """,
            (source, session_id, question_index),
        )
    conn.commit()


def session_offline_ready(conn, session_id: str) -> bool:
    """True when every answer with audio has an offline decision recorded."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
              COUNT(*) FILTER (
                WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
              ) AS with_audio,
              COUNT(*) FILTER (
                WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
                  AND COALESCE(feedback->>'transcript_source', '') <> ''
              ) AS decided
            FROM interview_qa
            WHERE session_id = %s
            """,
            (session_id,),
        )
        row = cur.fetchone()
    if not row:
        return True
    with_audio, decided = int(row[0] or 0), int(row[1] or 0)
    return with_audio == 0 or decided >= with_audio


def publish_offline_ready(session_id: str) -> None:
    """Best-effort Kafka emit for Temporal offline gate."""
    brokers = os.environ.get("KAFKA_BROKERS", "kafka:9092")
    try:
        from kafka import KafkaProducer

        producer = KafkaProducer(
            bootstrap_servers=brokers.split(","),
            value_serializer=JsonValueSerializer(),
        )
        payload = {
            "event_type": "stt.offline.ready",
            "sessionId": session_id,
            "session_id": session_id,
        }
        event_id = str(uuid.uuid4())
        payload["event_id"] = event_id
        producer.send(
            _OFFLINE_READY_TOPIC,
            key=session_id.encode("utf-8"),
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )
        producer.flush(timeout=5)
        producer.close(timeout=5)
        logger.info("Published %s for session=%s", _OFFLINE_READY_TOPIC, session_id)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed to publish %s session=%s: %s", _OFFLINE_READY_TOPIC, session_id, exc)


def maybe_emit_offline_ready(conn, session_id: str) -> bool:
    if not session_offline_ready(conn, session_id):
        return False
    publish_offline_ready(session_id)
    return True
