"""Skill Normalizer — load IT skill graph from PostgreSQL, JSON fallback."""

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

    Primary source: PostgreSQL (skills, skill_synonyms, skill_relations, job_roles).
    Fallback: JSON data file (it_skills.json) when DB is unavailable or empty.
    """

    def __init__(self) -> None:
        self._graph = SkillGraphData()
        self._loaded = False
        self._domain_to_role: dict[str, str] = {}
        self._load_from_db()
        if not self._loaded:
            self._load_from_json()

    def _db_config(self) -> dict:
        return {
            "host": os.environ.get("DB_HOST", "localhost"),
            "port": int(os.environ.get("DB_PORT", "5432")),
            "dbname": os.environ.get("DB_NAME", "interview_platform"),
            "user": os.environ.get("DB_USER", "interview"),
            "password": os.environ.get("DB_PASSWORD", "interview_secret"),
        }

    def _index_skill(self, skill: Skill) -> None:
        self._graph.skills[skill.id] = skill
        for synonym in skill.synonyms:
            self._graph.synonym_index[synonym.lower()] = skill.id
        self._graph.synonym_index[skill.name.lower()] = skill.id
        self._graph.synonym_index[skill.id.lower()] = skill.id

    def _register_job(self, job: Job) -> None:
        self._graph.jobs[job.id] = job
        if job.domain and job.domain not in self._domain_to_role:
            self._domain_to_role[job.domain] = job.name

    def _load_from_db(self) -> None:
        """Load full skill graph from PostgreSQL when skills table is populated."""
        try:
            import psycopg2
        except ImportError:
            logger.warning("psycopg2 not installed, skipping DB skill graph load")
            return

        try:
            conn = psycopg2.connect(**self._db_config())
        except Exception as e:
            logger.warning("DB skill graph connect failed, using JSON fallback: %s", e)
            return

        try:
            cursor = conn.cursor()

            # Require skills rows; empty table → treat as unavailable
            cursor.execute(
                """
                SELECT EXISTS (
                    SELECT 1 FROM information_schema.tables
                    WHERE table_schema = 'public' AND table_name = 'skills'
                )
                """
            )
            if not cursor.fetchone()[0]:
                logger.info("skills table missing; using JSON fallback")
                return

            cursor.execute(
                "SELECT id, name, domain, category FROM skills"
            )
            skill_rows = cursor.fetchall()
            if not skill_rows:
                logger.info("skills table empty; using JSON fallback")
                return

            skills: dict[str, Skill] = {}
            for skill_id, name, domain, category in skill_rows:
                skills[skill_id] = Skill(
                    id=skill_id,
                    name=name or skill_id,
                    synonyms=[],
                    domain=domain or "",
                    parent_skills=[],
                    child_skills=[],
                    related_skills=[],
                    category=category or "",
                )

            cursor.execute("SELECT skill_id, synonym FROM skill_synonyms")
            for skill_id, synonym in cursor.fetchall():
                skill = skills.get(skill_id)
                if skill and synonym:
                    skill.synonyms.append(synonym)

            cursor.execute(
                "SELECT skill_id, related_skill_id, relation_type FROM skill_relations"
            )
            for skill_id, related_id, rel_type in cursor.fetchall():
                skill = skills.get(skill_id)
                if not skill:
                    continue
                if rel_type == "parent":
                    skill.parent_skills.append(related_id)
                elif rel_type == "child":
                    skill.child_skills.append(related_id)
                elif rel_type == "related":
                    skill.related_skills.append(related_id)

            for skill in skills.values():
                self._index_skill(skill)

            cursor.execute(
                "SELECT role_id, name, domain, keywords, focus_areas, "
                "required_skills, preferred_skills "
                "FROM job_roles"
            )
            for row in cursor.fetchall():
                role_id, name, domain, keywords, focus_areas, req_skills, pref_skills = row
                self._register_job(
                    Job(
                        id=role_id,
                        name=name,
                        domain=domain or "",
                        keywords=keywords or [],
                        focus_areas=focus_areas or "",
                        required_skills=req_skills or [],
                        preferred_skills=pref_skills or [],
                    )
                )

            self._loaded = True
            logger.info(
                "Skill graph loaded from DB: %s skills, %s jobs",
                len(self._graph.skills),
                len(self._graph.jobs),
            )
        except Exception as e:
            self._graph = SkillGraphData()
            self._domain_to_role = {}
            self._loaded = False
            logger.warning("DB skill graph load failed, using JSON fallback: %s", e)
        finally:
            conn.close()

    def _load_from_json(self) -> None:
        """Fallback: load from JSON file."""
        if not _DEFAULT_DATA_FILE.exists():
            logger.warning("JSON fallback file not found: %s", _DEFAULT_DATA_FILE)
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
                self._index_skill(skill)

            for job_id, job_data in raw.get("jobs", {}).items():
                self._register_job(
                    Job(
                        id=job_id,
                        name=job_data.get("name", job_id),
                        domain=job_data.get("domain", ""),
                        keywords=job_data.get("keywords", []),
                        focus_areas=job_data.get("focus_areas", ""),
                        required_skills=job_data.get("required_skills", []),
                        preferred_skills=job_data.get("preferred_skills", []),
                    )
                )

            self._loaded = True
            logger.info(
                "Skill graph loaded from JSON fallback: %s skills, %s jobs",
                len(self._graph.skills),
                len(self._graph.jobs),
            )
        except Exception as e:
            logger.error("Failed to load skill graph from JSON: %s", e)

    # === Public API ===

    def search_terms(self, skill_name: str) -> list[str]:
        """Return lowercase CV/JD search needles for a skill label.

        Uses graph canonical id, display name, and synonyms only — never
        related/parent/child skills (those are implication, not aliases).

        Unknown skills (not in the graph) fall back to the literal label and a
        punctuation-stripped compact form. No invented synonyms.
        """
        raw = (skill_name or "").strip()
        if not raw:
            return []

        terms: list[str] = []
        seen: set[str] = set()

        def add(term: str) -> None:
            t = (term or "").strip().lower()
            if not t or t in seen:
                return
            seen.add(t)
            terms.append(t)

        skill_id = self.normalize(raw)
        if skill_id:
            skill = self._graph.skills.get(skill_id)
            if skill:
                add(skill.id)
                add(skill.name)
                for synonym in skill.synonyms:
                    add(synonym)
            else:
                add(skill_id)
            return terms

        # Not in graph — literal + compact only (no invented synonyms).
        add(raw)
        compact = re.sub(r"[\s._-]+", "", raw.lower())
        if compact != raw.lower():
            add(compact)
        # Parenthetical fragment alone (e.g. leftover after failed resolve).
        for inner in re.findall(r"\(([^)]+)\)", raw.lower()):
            add(inner.strip())
            add(re.sub(r"[\s._-]+", "", inner))
        return terms

    def normalize(self, raw_skill: str) -> str | None:
        """Normalize a raw skill string to its canonical ID.

        Resolves noisy JD labels via, in order:
        1. Exact synonym index hit
        2. Parenthetical alias — ``Amazon Web Services (AWS)`` → ``aws``
        3. Label with parentheses stripped
        4. Compact form — ``Node JS`` → ``nodejs``
        5. Longest whole-token synonym contained in the phrase —
           ``Microservices architecture`` → ``microservices``
        """
        if not raw_skill:
            return None
        key = raw_skill.lower().strip()
        if not key:
            return None

        hit = self._graph.synonym_index.get(key)
        if hit:
            return hit

        # Prefer explicit parenthetical aliases (often the short form HR writes).
        for inner in re.findall(r"\(([^)]+)\)", key):
            inner_key = inner.strip()
            hit = self._graph.synonym_index.get(inner_key)
            if hit:
                return hit
            compact_inner = re.sub(r"[\s._-]+", "", inner_key)
            hit = self._graph.synonym_index.get(compact_inner)
            if hit:
                return hit

        no_paren = re.sub(r"\([^)]*\)", " ", key)
        no_paren = re.sub(r"\s+", " ", no_paren).strip(" -_,./")
        if no_paren and no_paren != key:
            hit = self._graph.synonym_index.get(no_paren)
            if hit:
                return hit
            compact_np = re.sub(r"[\s._-]+", "", no_paren)
            hit = self._graph.synonym_index.get(compact_np)
            if hit:
                return hit

        compact = re.sub(r"[\s._-]+", "", key)
        hit = self._graph.synonym_index.get(compact)
        if hit:
            return hit

        return self._normalize_by_longest_synonym(no_paren or key)

    def _normalize_by_longest_synonym(self, text: str) -> str | None:
        """Map a phrase to the skill whose synonym is the longest whole-token hit."""
        if not text:
            return None
        best_id: str | None = None
        best_len = 0
        for syn, skill_id in self._graph.synonym_index.items():
            if not syn:
                continue
            # Skip ultra-short tokens unless they equal the whole phrase
            # (avoids ``go`` / ``r`` / ``ai`` false hits inside longer words).
            if len(syn) < 3 and syn != text:
                continue
            if not re.search(
                rf"(?<![a-z0-9]){re.escape(syn)}(?![a-z0-9])",
                text,
            ):
                continue
            if len(syn) > best_len:
                best_len = len(syn)
                best_id = skill_id
        return best_id

    def normalize_with_name(self, raw_skill: str) -> tuple[str | None, str | None]:
        """Normalize and return (canonical_id, display_name) tuple."""
        skill_id = self.normalize(raw_skill)
        if skill_id and skill_id in self._graph.skills:
            return skill_id, self._graph.skills[skill_id].name
        return None, None

    def extract_skills(self, text: str) -> list[str]:
        """Extract recognized IT skills from free text.

        Only matches skills that have a domain set (IT custom skills).
        Skills without an IT domain are excluded to avoid false positives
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
        """Check if having skill A implies knowledge of skill B.

        Only parent/child hierarchy — not ``related_skills`` (those are
        co-occurrence edges and over-imply evidence).
        """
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
