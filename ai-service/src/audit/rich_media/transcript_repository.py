"""SQL for offline transcript write-back on ``interview_qa`` (no commits here)."""

from __future__ import annotations

from typing import Any


def fetch_answer_for_write_back(conn: Any, session_id: str, question_index: int) -> tuple | None:
    """QA row plus the candidate / CV / JD context used to adjudicate a transcript."""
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
        return cur.fetchone()


def mark_live_transcript_kept(conn: Any, qa_id: Any, offline_text: str) -> None:
    """Keep the live answer; store the rejected offline text under feedback."""
    with conn.cursor() as cur:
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
            (offline_text, qa_id),
        )


def update_answer_text(conn: Any, qa_id: Any, answer_text: str, feedback_json: str) -> None:
    """Replace ``answer_text`` and merge ``feedback_json`` into ``feedback``."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE interview_qa
               SET answer_text = %s,
                   feedback = COALESCE(feedback, '{}'::jsonb) || %s::jsonb
             WHERE id = %s
            """,
            (answer_text, feedback_json, qa_id),
        )


def set_transcript_source_if_unset(
    conn: Any, session_id: str, question_index: int, source: str
) -> None:
    """Record ``source`` only when no transcript decision exists yet."""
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


def count_answers_with_audio_and_decision(conn: Any, session_id: str) -> tuple | None:
    """``(answers with audio, answers with a transcript decision)`` or None."""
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
        return cur.fetchone()
