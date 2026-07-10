"""Skill Normalizer — reads IT job roles from PostgreSQL job_roles table.

Falls back to JSON file for skill synonyms if DB is unavailable.
"""

from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path

from .models import Job, Skill, SkillGraphData

logger = logging.getLogger(__name__)

_DATA_DIR = Path(__file__).parent / "data"
_DEFAULT_DATA_FILE = _DATA_DIR / "it_skills.json"


class SkillNormalizer:
    """Normalize raw skill strings to canonical IDs.

    Primary source: PostgreSQL job_roles table (role detection + focus areas).
    Skill synonyms: JSON data file (it_skills.json).
    """

    def __init__(self) -> None:
        self._graph = SkillGraphData()
        self._loaded = False
        self._domain_to_role: dict[str, str] = {}
        self._load_from_db()
        if not self._loaded:
            self._load_from_json()

    def _load_from_db(self) -> None:
        """Load IT job role data from PostgreSQL job_roles table.

        Loads only the job_roles table (role detection + focus areas).
        Skill synonyms are loaded from the JSON fallback file separately.
        """
        try:
            import psycopg2
        except ImportError:
            logger.warning("psycopg2 not installed, skipping DB job roles load")
            return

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

            cursor.execute(
                "SELECT role_id, name, domain, keywords, focus_areas, "
                "required_skills, preferred_skills "
                "FROM job_roles"
            )
            job_rows = cursor.fetchall()
            for row in job_rows:
                role_id, name, domain, keywords, focus_areas, req_skills, pref_skills = row
                job = Job(
                    id=role_id,
                    name=name,
                    domain=domain or "",
                    keywords=keywords or [],
                    focus_areas=focus_areas or "",
                    required_skills=req_skills or [],
                    preferred_skills=pref_skills or [],
                )
                self._graph.jobs[role_id] = job
                if domain and domain not in self._domain_to_role:
                    self._domain_to_role[domain] = name

            conn.close()
            logger.info(f"Job roles loaded from DB: {len(self._graph.jobs)} roles")

        except Exception as e:
            logger.warning(f"DB job_roles load failed, proceeding with JSON only: {e}")

    def _load_from_json(self) -> None:
        """Fallback: load from JSON file."""
        if not _DEFAULT_DATA_FILE.exists():
            logger.warning(f"JSON fallback file not found: {_DEFAULT_DATA_FILE}")
            return

        try:
            with open(_DEFAULT_DATA_FILE, "r", encoding="utf-8") as f:
                raw = json.load(f)

            for skill_id, skill_data in raw.get("skills", {}).items():
                skill = Skill(
                    id=skill_id,
                    name=skill_data.get("name", skill_id),
                    synonyms=skill_data.get("synonyms", []),
                    domain=skill_data.get("domain", ""),
                    parent_skills=skill_data.get("parent_skills", []),
                    child_skills=skill_data.get("child_skills", []),
                    related_skills=skill_data.get("related_skills", []),
                    category=skill_data.get("category", ""),
                )
                self._graph.skills[skill_id] = skill
                for synonym in skill.synonyms:
                    self._graph.synonym_index[synonym.lower()] = skill_id
                self._graph.synonym_index[skill.name.lower()] = skill_id
                self._graph.synonym_index[skill_id.lower()] = skill_id

            # Load jobs from JSON
            for job_id, job_data in raw.get("jobs", {}).items():
                job = Job(
                    id=job_id,
                    name=job_data.get("name", job_id),
                    domain=job_data.get("domain", ""),
                    keywords=job_data.get("keywords", []),
                    focus_areas=job_data.get("focus_areas", ""),
                    required_skills=job_data.get("required_skills", []),
                    preferred_skills=job_data.get("preferred_skills", []),
                )
                self._graph.jobs[job_id] = job
                domain = job_data.get("domain", "")
                if domain and domain not in self._domain_to_role:
                    self._domain_to_role[domain] = job.name

            self._loaded = True
            logger.info(
                f"Skill graph loaded from JSON fallback: {len(self._graph.skills)} skills, "
                f"{len(self._graph.jobs)} jobs"
            )
        except Exception as e:
            logger.error(f"Failed to load skill graph from JSON: {e}")

    # === Public API ===

    def normalize(self, raw_skill: str) -> str | None:
        """Normalize a raw skill string to its canonical ID."""
        if not raw_skill:
            return None
        return self._graph.synonym_index.get(raw_skill.lower().strip())

    def normalize_with_name(self, raw_skill: str) -> tuple[str | None, str | None]:
        """Normalize and return (canonical_id, display_name) tuple."""
        skill_id = self.normalize(raw_skill)
        if skill_id and skill_id in self._graph.skills:
            return skill_id, self._graph.skills[skill_id].name
        return None, None

    def extract_skills(self, text: str) -> list[str]:
        """Extract recognized IT skills from free text.

        Only matches skills that have a domain set (IT custom skills).
        ESCO skills without domain are excluded to avoid false positives
        like 'sing', 'remove dust', etc.
        """
        if not text:
            return []

        text_lower = text.lower()
        found_ids: set[str] = set()

        # Only use synonyms from skills that have a domain (IT-relevant)
        it_synonyms = {
            syn: skill_id
            for syn, skill_id in self._graph.synonym_index.items()
            if skill_id in self._graph.skills and self._graph.skills[skill_id].domain
        }

        sorted_synonyms = sorted(it_synonyms.keys(), key=len, reverse=True)

        for synonym in sorted_synonyms:
            if len(synonym) < 2:
                continue
            if len(synonym) <= 3:
                pattern = r"\b" + re.escape(synonym) + r"\b"
                if re.search(pattern, text_lower):
                    found_ids.add(it_synonyms[synonym])
            else:
                if synonym in text_lower:
                    found_ids.add(it_synonyms[synonym])

        return list(found_ids)

    def get_skill(self, skill_id: str) -> Skill | None:
        """Get full Skill object by ID."""
        return self._graph.skills.get(skill_id)

    def get_domain(self, skill_id: str) -> str:
        """Get the domain of a skill."""
        skill = self._graph.skills.get(skill_id)
        return skill.domain if skill else ""

    def get_related(self, skill_id: str) -> list[str]:
        """Get related skill IDs."""
        skill = self._graph.skills.get(skill_id)
        return skill.related_skills if skill else []

    def get_parent_skills(self, skill_id: str) -> list[str]:
        """Get parent skill IDs."""
        skill = self._graph.skills.get(skill_id)
        return skill.parent_skills if skill else []

    def get_child_skills(self, skill_id: str) -> list[str]:
        """Get child skill IDs."""
        skill = self._graph.skills.get(skill_id)
        return skill.child_skills if skill else []

    def is_child_of(self, skill_id: str, parent_id: str) -> bool:
        """Check if skill_id is a child (or grandchild) of parent_id."""
        visited: set[str] = set()
        return self._is_descendant(skill_id, parent_id, visited)

    def _is_descendant(self, skill_id: str, ancestor_id: str, visited: set[str]) -> bool:
        """Recursive check for ancestor relationship."""
        if skill_id in visited:
            return False
        visited.add(skill_id)

        skill = self._graph.skills.get(skill_id)
        if not skill:
            return False

        if ancestor_id in skill.parent_skills:
            return True

        for parent_id in skill.parent_skills:
            if self._is_descendant(parent_id, ancestor_id, visited):
                return True

        return False

    def implies_skill(self, evidenced_id: str, target_id: str) -> bool:
        """Check if having skill A implies knowledge of skill B."""
        if evidenced_id == target_id:
            return True

        evidenced = self._graph.skills.get(evidenced_id)
        if not evidenced:
            return False

        if target_id in evidenced.parent_skills:
            return True

        target = self._graph.skills.get(target_id)
        if target and evidenced_id in target.child_skills:
            return True

        if target_id in evidenced.related_skills:
            return True

        return False

    def get_all_skill_ids(self) -> list[str]:
        """Get all known skill IDs."""
        return list(self._graph.skills.keys())

    def get_skills_by_domain(self, domain: str) -> list[str]:
        """Get all skill IDs in a given domain."""
        return [
            sid
            for sid, skill in self._graph.skills.items()
            if skill.domain.lower() == domain.lower()
        ]

    def get_role_for_domain(self, domain: str) -> str:
        """Get role name mapped to a domain."""
        return self._domain_to_role.get(domain, "")

    def get_domain_to_role_map(self) -> dict[str, str]:
        """Get full domain → role name mapping."""
        return dict(self._domain_to_role)

    def get_job(self, job_id: str) -> Job | None:
        """Get a Job by its ID."""
        return self._graph.jobs.get(job_id)

    def get_role_focus_areas(self, role_name: str) -> str:
        """Get focus areas prompt for a given role name."""
        for job in self._graph.jobs.values():
            if job.name == role_name:
                return job.focus_areas
        return ""

    def detect_role_from_keywords(self, text: str) -> str | None:
        """Detect role from text using job keywords data."""
        text_lower = text.lower()
        for job in self._graph.jobs.values():
            for keyword in job.keywords:
                if keyword.lower() in text_lower:
                    return job.name
        return None

    @property
    def skill_count(self) -> int:
        """Total number of skills in the graph."""
        return len(self._graph.skills)

    @property
    def job_count(self) -> int:
        """Total number of jobs in the graph."""
        return len(self._graph.jobs)
