"""Agent 1: Semantic skill verification via LLM."""

from __future__ import annotations

import logging

from ..llm_provider import LLMClient
from ..skill_graph import SkillNormalizer

logger = logging.getLogger(__name__)


class ContextMatcher:
    """Agent 1: Semantic skill verification."""

    def __init__(self, llm_client: LLMClient, normalizer: SkillNormalizer | None = None) -> None:
        self._llm_client = llm_client
        self._normalizer = normalizer or SkillNormalizer()

    def verify_skills(self, structured_data: dict[str, list[str]]) -> list[dict]:
        """Verify each skill against experience/projects via LLM.

        Uses the fast-role model for structured matching.
        """
        skills = structured_data.get("skills", [])
        experience = structured_data.get("experience", [])
        projects = structured_data.get("projects", [])

        if not skills:
            return []

        prompt = f"""You are a technical skill verifier. For EACH skill listed below, determine if it is evidenced in the Experience/Projects sections.

SKILLS TO VERIFY:
{chr(10).join(f'- {s}' for s in skills)}

EXPERIENCE:
{chr(10).join(f'- {e[:300]}' for e in experience)}

PROJECTS:
{chr(10).join(f'- {p[:300]}' for p in projects)}

For EACH skill, return a JSON array with:
- "skill": the skill name
- "status": "evidenced" (explicitly used), "contextual" (strongly implied), or "unsupported" (no evidence)
- "evidence_quote": exact text that proves the skill (empty if unsupported)
- "reasoning": 1 sentence explaining your decision

IMPORTANT: Consider semantic equivalence:
- "React 19" evidences "React.js"
- "Docker Compose" evidences "Docker"
- "built microservices with separate read/write flows" implies "CQRS"
- "GitLab CI for image building" evidences "CI/CD"
- "configured Nginx Reverse Proxy" evidences "Nginx"
- "3 DigitalOcean nodes" evidences "Digital Ocean"

Return ONLY a JSON array. No explanation outside JSON."""

        try:
            result = self._llm_client.generate_json(
                system_prompt="You are a precise technical skill verifier for IT resumes. Return only valid JSON array.",
                user_prompt=prompt,
                temperature=0.2,
                model=getattr(self._llm_client, "fast_model", None),
            )
            if isinstance(result, list):
                return result
            if isinstance(result, dict) and "skill_verification" in result:
                return result["skill_verification"]
            if isinstance(result, dict) and "skills" in result:
                return result["skills"]
            return []
        except Exception as e:
            logger.warning(f"Skill verification agent failed: {e}")
            return []

    def detect_role_and_level(self, structured_data: dict[str, list[str]]) -> tuple[str, str]:
        """Detect the candidate's target role and seniority level from CV content.

        Uses SkillNormalizer's domain + job data to detect role.
        No hardcoded mappings — all data comes from DB/JSON.
        """
        summary = " ".join(structured_data.get("summary", []))
        experience = " ".join(structured_data.get("experience", []))
        skills = " ".join(structured_data.get("skills", []))
        combined = (summary + " " + experience + " " + skills).lower()

        # Step 1: Try keyword-based detection from job data
        keyword_role = self._normalizer.detect_role_from_keywords(combined)
        if keyword_role:
            role = keyword_role
        else:
            # Step 2: Domain-based detection using skill counts
            extracted = self._normalizer.extract_skills(combined)
            domain_counts: dict[str, int] = {}
            for skill_id in extracted:
                domain = self._normalizer.get_domain(skill_id)
                if domain:
                    domain_counts[domain] = domain_counts.get(domain, 0) + 1

            if domain_counts:
                top_domain = max(domain_counts, key=domain_counts.get)  # type: ignore[arg-type]
                # Special case: both Frontend and Backend strong → Fullstack
                frontend_count = domain_counts.get("Frontend", 0)
                backend_count = domain_counts.get("Backend", 0)
                if frontend_count >= 3 and backend_count >= 3:
                    role = self._normalizer.get_role_for_domain("Fullstack") or "Fullstack Developer"
                else:
                    role = self._normalizer.get_role_for_domain(top_domain) or "Backend Developer"
            else:
                role = "Backend Developer"

        # Detect level from text
        if "senior" in combined or "lead" in combined or "architect" in combined:
            level = "Senior"
        elif "junior" in combined or "intern" in combined:
            level = "Junior"
        else:
            level = "Mid-level"

        return role, level

    def get_role_focus(self, role: str) -> str:
        """Return role-specific focus areas for the technical reviewer prompt.

        Reads from job data (DB/JSON). No hardcoded mappings.
        """
        focus = self._normalizer.get_role_focus_areas(role)
        if focus:
            return focus
        # Fallback: generic focus
        return "Focus on technical depth, code quality, and practical experience."
