"""SQL for CV structured-data cache and JD-match results.

Every function takes an open connection owned by the caller; callers wrap
writes in ``infrastructure.unit_of_work`` (one commit per block, rollback on
error) — no function here commits or rolls back.
"""

from __future__ import annotations

from typing import Any

_UPSERT_STRUCTURED_DATA_SQL = """INSERT INTO cv_structured_data (file_id, user_id, structured_data)
                       VALUES (%s, %s, %s::jsonb)
                       ON CONFLICT (file_id) DO UPDATE
                       SET structured_data = EXCLUDED.structured_data"""

_SELECT_STRUCTURED_DATA_SQL = "SELECT structured_data FROM cv_structured_data WHERE file_id = %s"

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


def upsert_structured_data(conn: Any, file_id: str, user_id: str, structured_json: str) -> None:
    with conn.cursor() as cursor:
        cursor.execute(_UPSERT_STRUCTURED_DATA_SQL, (file_id, user_id, structured_json))


def find_structured_data(conn: Any, file_id: str) -> Any | None:
    """Return the stored ``structured_data`` value (JSON str or object) or None."""
    with conn.cursor() as cursor:
        cursor.execute(_SELECT_STRUCTURED_DATA_SQL, (file_id,))
        row = cursor.fetchone()
    return row[0] if row else None


def find_campaign_jd_text(conn: Any, file_id: str) -> Any | None:
    """Return the raw campaign JD text linked to this CV (or None)."""
    with conn.cursor() as cursor:
        cursor.execute(_CAMPAIGN_JD_TEXT_SQL, (file_id, file_id))
        row = cursor.fetchone()
    return row[0] if row else None


def upsert_jd_match(
    conn: Any, user_id: str, file_id: str, mode: str, match_json: str, language: str
) -> None:
    with conn.cursor() as cursor:
        cursor.execute(_UPSERT_JD_MATCH_SQL, (user_id, file_id, mode, match_json, language))


def store_campaign_jd_match(
    conn: Any,
    *,
    user_id: str,
    file_id: str,
    mode: str,
    match_json: str,
    language: str,
    score: int,
    rationale: str,
    advance: bool,
) -> None:
    """Upsert the JD match and patch the stored briefing (single cursor)."""
    with conn.cursor() as cursor:
        cursor.execute(_UPSERT_JD_MATCH_SQL, (user_id, file_id, mode, match_json, language))
        # Patch stored analysis briefing so HR sees JD fit without re-paste.
        cursor.execute(_PATCH_BRIEFING_FIT_SQL, (score, rationale, file_id, user_id))
        if advance:
            cursor.execute(_PATCH_BRIEFING_ADVANCE_SQL, (file_id, user_id))
