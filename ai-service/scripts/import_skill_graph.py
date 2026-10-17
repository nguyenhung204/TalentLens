#!/usr/bin/env python3
"""Import IT skill graph from it_skills.json into PostgreSQL (idempotent upsert).

Reads: ai-service/src/cv_analysis/skill_graph/data/it_skills.json
Writes: skills, skill_synonyms, skill_relations, job_roles

Usage (host, against local Docker Postgres):
  python ai-service/scripts/import_skill_graph.py

Env: DATABASE_URL, or DB_HOST/DB_PORT/DB_NAME/DB_USER (defaults localhost,
5432, interview_platform, interview) plus DB_PASSWORD (required, no default —
use the POSTGRES_PASSWORD from your .env).

Fresh compose: init-db/14-skill-graph.sql creates empty tables; then run this script.
Existing volume: apply 14-skill-graph.sql manually, then run this script.
"""

from __future__ import annotations

import json
import logging
import os
import sys
from pathlib import Path

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("import_skill_graph")

_JSON_PATH = (
    Path(__file__).resolve().parents[1]
    / "src"
    / "cv_analysis"
    / "skill_graph"
    / "data"
    / "it_skills.json"
)

_RELATION_KEYS = (
    ("parent_skills", "parent"),
    ("child_skills", "child"),
    ("related_skills", "related"),
)


# Run from the host as a plain file: make ai-service/src importable for the
# shared connection config (single source, no secret defaults).
_SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(_SRC_DIR) not in sys.path:
    sys.path.insert(0, str(_SRC_DIR))

from infrastructure.connection_config import db_connect  # noqa: E402


def _load_json(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def import_graph(conn, data: dict) -> None:
    skills = data.get("skills") or {}
    jobs = data.get("jobs") or {}
    skill_ids = set(skills.keys())

    cur = conn.cursor()

    # ── skills ──────────────────────────────────────────────────────────────
    for skill_id, raw in skills.items():
        cur.execute(
            """
            INSERT INTO skills (id, name, domain, category, updated_at)
            VALUES (%s, %s, %s, %s, NOW())
            ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name,
                domain = EXCLUDED.domain,
                category = EXCLUDED.category,
                updated_at = NOW()
            """,
            (
                skill_id,
                raw.get("name") or skill_id,
                raw.get("domain") or "",
                raw.get("category") or "",
            ),
        )

    # ── synonyms (replace per skill for idempotent re-seed) ─────────────────
    for skill_id, raw in skills.items():
        cur.execute("DELETE FROM skill_synonyms WHERE skill_id = %s", (skill_id,))
        seen: set[str] = set()
        for synonym in raw.get("synonyms") or []:
            syn = (synonym or "").strip()
            if not syn:
                continue
            key = syn.lower()
            if key in seen:
                continue
            seen.add(key)
            cur.execute(
                """
                INSERT INTO skill_synonyms (skill_id, synonym)
                VALUES (%s, %s)
                ON CONFLICT (skill_id, synonym) DO NOTHING
                """,
                (skill_id, syn),
            )

    # ── relations (replace per skill; skip orphans not in skills map) ───────
    for skill_id, raw in skills.items():
        cur.execute("DELETE FROM skill_relations WHERE skill_id = %s", (skill_id,))
        seen_rel: set[tuple[str, str]] = set()
        for field, rel_type in _RELATION_KEYS:
            for target in raw.get(field) or []:
                if not target or target == skill_id or target not in skill_ids:
                    continue
                key = (target, rel_type)
                if key in seen_rel:
                    continue
                seen_rel.add(key)
                cur.execute(
                    """
                    INSERT INTO skill_relations
                        (skill_id, related_skill_id, relation_type)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (skill_id, related_skill_id, relation_type)
                    DO NOTHING
                    """,
                    (skill_id, target, rel_type),
                )

    # ── job_roles (existing table from 01-schema.sql) ───────────────────────
    for role_id, raw in jobs.items():
        cur.execute(
            """
            INSERT INTO job_roles (
                role_id, name, domain, keywords, focus_areas,
                required_skills, preferred_skills, source
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, 'it_skills')
            ON CONFLICT (role_id) DO UPDATE SET
                name = EXCLUDED.name,
                domain = EXCLUDED.domain,
                keywords = EXCLUDED.keywords,
                focus_areas = EXCLUDED.focus_areas,
                required_skills = EXCLUDED.required_skills,
                preferred_skills = EXCLUDED.preferred_skills,
                source = EXCLUDED.source
            """,
            (
                role_id,
                raw.get("name") or role_id,
                raw.get("domain") or "",
                raw.get("keywords") or [],
                raw.get("focus_areas") or "",
                raw.get("required_skills") or [],
                raw.get("preferred_skills") or [],
            ),
        )

    conn.commit()
    cur.execute("SELECT COUNT(*) FROM skills")
    n_skills = cur.fetchone()[0]
    cur.execute("SELECT COUNT(*) FROM skill_synonyms")
    n_syn = cur.fetchone()[0]
    cur.execute("SELECT COUNT(*) FROM skill_relations")
    n_rel = cur.fetchone()[0]
    cur.execute(
        "SELECT COUNT(*) FROM job_roles WHERE source = 'it_skills'"
    )
    n_jobs = cur.fetchone()[0]
    cur.close()
    logger.info(
        "Imported skills=%s synonyms=%s relations=%s job_roles=%s",
        n_skills,
        n_syn,
        n_rel,
        n_jobs,
    )


def main() -> int:
    path = Path(os.environ.get("SKILL_GRAPH_JSON", str(_JSON_PATH)))
    if not path.exists():
        logger.error("JSON not found: %s", path)
        return 1

    try:
        import psycopg2  # noqa: F401
    except ImportError:
        logger.error("psycopg2 is required (pip install psycopg2-binary)")
        return 1

    data = _load_json(path)
    logger.info(
        "Connecting to %s",
        "DATABASE_URL"
        if os.environ.get("DATABASE_URL")
        else "%s:%s/%s as %s"
        % (
            os.environ.get("DB_HOST", "localhost"),
            os.environ.get("DB_PORT", "5432"),
            os.environ.get("DB_NAME", "interview_platform"),
            os.environ.get("DB_USER", "interview"),
        ),
    )
    try:
        conn = db_connect()
    except Exception as exc:
        logger.error("DB connect failed: %s", exc)
        return 1

    try:
        # Fail fast if migration not applied
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'skills'
                """
            )
            if cur.fetchone() is None:
                logger.error(
                    "Table 'skills' missing — apply docker/init-db/14-skill-graph.sql first"
                )
                return 1
        import_graph(conn, data)
    except Exception as exc:
        conn.rollback()
        logger.error("Import failed: %s", exc)
        return 1
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
