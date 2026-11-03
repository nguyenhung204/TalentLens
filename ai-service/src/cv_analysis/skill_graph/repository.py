"""PostgreSQL access for the skill graph (all SQL lives here)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass
class SkillGraphRows:
    """Raw rows of the skill graph tables, in query order."""

    skills: list[tuple]
    synonyms: list[tuple]
    relations: list[tuple]
    roles: list[tuple]


def psycopg2_available() -> bool:
    """True when the PostgreSQL driver can be imported."""
    try:
        import psycopg2  # noqa: F401
    except ImportError:
        return False
    return True


def connect() -> Any:
    """Open a DB connection through the shared connection config."""
    from infrastructure.connection_config import db_connect

    return db_connect()


def load_skill_graph_rows(conn: Any) -> SkillGraphRows | None:
    """Read the skill graph tables.

    Returns ``None`` when the ``skills`` table does not exist; ``skills`` is
    empty (and the other lists are left empty) when the table has no rows.
    """
    cursor = conn.cursor()

    cursor.execute(
        """
        SELECT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'skills'
        )
        """
    )
    if not cursor.fetchone()[0]:
        return None

    cursor.execute(
        "SELECT id, name, domain, category FROM skills"
    )
    skill_rows = cursor.fetchall()
    if not skill_rows:
        return SkillGraphRows(skills=[], synonyms=[], relations=[], roles=[])

    cursor.execute("SELECT skill_id, synonym FROM skill_synonyms")
    synonym_rows = cursor.fetchall()

    cursor.execute(
        "SELECT skill_id, related_skill_id, relation_type FROM skill_relations"
    )
    relation_rows = cursor.fetchall()

    cursor.execute(
        "SELECT role_id, name, domain, keywords, focus_areas, "
        "required_skills, preferred_skills "
        "FROM job_roles"
    )
    role_rows = cursor.fetchall()

    return SkillGraphRows(
        skills=skill_rows,
        synonyms=synonym_rows,
        relations=relation_rows,
        roles=role_rows,
    )
