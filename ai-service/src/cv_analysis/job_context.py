"""Job Context — match CV target job to ESCO occupations and extract required skills."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass

logger = logging.getLogger(__name__)


@dataclass
class JobContext:
    """Context about the target job for CV analysis."""

    occupation_name: str
    occupation_uri: str
    essential_skills: list[str]  # Skill names required for this job
    optional_skills: list[str]   # Nice-to-have skills
    matched_skills: list[str]    # Skills from CV that match job requirements
    unmentioned_essential: list[str]  # Essential skills NOT found in CV


def find_job_context(
    target_role: str,
    cv_skills: list[str],
) -> JobContext | None:
    """Find ESCO occupation matching target_role and compute skill gaps.

    Returns None if DB unavailable or no match found.
    """
    try:
        import psycopg2
    except ImportError:
        return None

    db_config = {
        "host": os.environ.get("DB_HOST", "localhost"),
        "port": int(os.environ.get("DB_PORT", "5432")),
        "dbname": os.environ.get("DB_NAME", "interview_platform"),
        "user": os.environ.get("DB_USER", "interview"),
        "password": os.environ.get("DB_PASSWORD", "interview_secret"),
    }

    try:
        conn = psycopg2.connect(**db_config)
        cursor = conn.cursor()

        # Find best matching occupation by name similarity
        cursor.execute(
            """SELECT concept_uri, preferred_label
               FROM esco_occupations
               WHERE LOWER(preferred_label) LIKE %s
               ORDER BY LENGTH(preferred_label) ASC
               LIMIT 1""",
            (f"%{target_role.lower()}%",),
        )
        row = cursor.fetchone()

        if not row:
            # Try broader match with keywords
            keywords = target_role.lower().split()
            for keyword in keywords:
                if len(keyword) < 4:
                    continue
                cursor.execute(
                    """SELECT concept_uri, preferred_label
                       FROM esco_occupations
                       WHERE LOWER(preferred_label) LIKE %s
                       LIMIT 1""",
                    (f"%{keyword}%",),
                )
                row = cursor.fetchone()
                if row:
                    break

        if not row:
            conn.close()
            return None

        occupation_uri, occupation_name = row

        # Get essential skills for this occupation
        cursor.execute(
            """SELECT s.preferred_label, r.relation_type
               FROM esco_occupation_skill_relations r
               JOIN esco_skills s ON s.concept_uri = r.skill_uri
               WHERE r.occupation_uri = %s
               ORDER BY r.relation_type, s.preferred_label""",
            (occupation_uri,),
        )

        essential_skills: list[str] = []
        optional_skills: list[str] = []

        for skill_name, relation_type in cursor.fetchall():
            if relation_type == "essential":
                essential_skills.append(skill_name)
            else:
                optional_skills.append(skill_name)

        conn.close()

        # Compare CV skills with job requirements
        cv_skills_lower = {s.lower() for s in cv_skills}
        matched = [s for s in essential_skills if s.lower() in cv_skills_lower]
        unmentioned = [s for s in essential_skills if s.lower() not in cv_skills_lower]

        return JobContext(
            occupation_name=occupation_name,
            occupation_uri=occupation_uri,
            essential_skills=essential_skills[:30],  # Limit for prompt size
            optional_skills=optional_skills[:20],
            matched_skills=matched,
            unmentioned_essential=unmentioned[:15],
        )

    except Exception as e:
        logger.warning(f"Job context lookup failed: {e}")
        return None
