"""Agent 2: Technical review with role-based persona."""

from __future__ import annotations

import logging

from ..groq_client import GroqLLMClient, GroqLLMClientError
from ..config import CVAnalysisConfig

logger = logging.getLogger(__name__)


class TechnicalReviewer:
    """Agent 2: Technical review with role-based persona."""

    def __init__(self, groq_client: GroqLLMClient, config: CVAnalysisConfig) -> None:
        self._groq_client = groq_client
        self._config = config
        self._last_failure_reason: str | None = None

    @property
    def last_failure_reason(self) -> str | None:
        """Return the last LLM failure reason, or None if no failure occurred."""
        return self._last_failure_reason

    def review(
        self,
        extracted_text: str,
        structured_data: dict[str, list[str]],
        language: str,
        role: str,
        level: str,
        role_focus: str,
        job_context=None,
        evidenced_skills: list[str] | None = None,
    ) -> dict:
        """Run technical review via LLM. Returns parsed JSON result or fallback."""
        self._last_failure_reason = None

        system_prompt = self._build_system_prompt(
            language=language, role=role, level=level, role_focus=role_focus,
            job_context=job_context,
            evidenced_skills=evidenced_skills,
        )
        user_prompt = self._build_user_prompt(extracted_text, structured_data)

        max_attempts = 2

        for attempt in range(max_attempts):
            try:
                result = self._groq_client.generate_json(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=0.6,
                )
                return result
            except GroqLLMClientError as e:
                failure_reason = self._classify_llm_failure(e)

                if failure_reason == "llm_connection_refused":
                    logger.warning(f"LLM connection refused, returning partial result: {e}")
                    self._last_failure_reason = "llm_connection_refused"
                    return self._fallback_result()

                if attempt < max_attempts - 1:
                    logger.warning(
                        f"Technical reviewer attempt {attempt + 1} failed ({failure_reason}), retrying: {e}"
                    )
                    continue

                logger.error(
                    f"Technical reviewer failed after {max_attempts} attempts ({failure_reason}): {e}"
                )
                self._last_failure_reason = failure_reason
                return self._fallback_result()

        return self._fallback_result()

    def _build_system_prompt(
        self,
        language: str = "en",
        role: str | None = None,
        level: str | None = None,
        role_focus: str | None = None,
        job_context=None,
        evidenced_skills: list[str] | None = None,
    ) -> str:
        """Build the system prompt for LLM CV analysis with language and persona."""
        language_instruction = (
            "- Generate ALL output in English for a hiring-team audience. "
            "Never address the candidate as 'you'. Use recruiter language "
            "(screening risks, evidence gaps, interview probes)."
        )
        if language == "vi":
            language_instruction = (
                "- Generate ALL textual output (descriptions, commentary, recommendations, "
                "assessments) in Vietnamese for nhà tuyển dụng / hiring team. "
                "Không xưng hô với ứng viên bằng 'bạn'. "
                "Preserve technical terms (programming languages, framework names, tool names, "
                "methodologies) in their original English form."
            )

        # Build role persona section
        persona_section = ""
        if role and level:
            persona_section = f"""
## ROLE CONTEXT
You are evaluating this CV for a **{level} {role}** position. {role_focus or ''}
Tailor your feedback to this role's specific requirements and expected seniority level.
"""

        # Build job context section from ESCO data
        job_context_section = ""
        if job_context:
            matched_str = ", ".join(job_context.matched_skills[:10]) if job_context.matched_skills else "None matched"
            essential_str = ", ".join(job_context.essential_skills[:15]) if job_context.essential_skills else "N/A"
            job_context_section = f"""
## JOB KNOWLEDGE BASE (ESCO: {job_context.occupation_name})
Based on industry standards, this role typically requires:
- **Essential skills**: {essential_str}
- **CV already covers**: {matched_str}

USE THIS CONTEXT TO:
1. Evaluate keyword_coverage score based on how well CV skills align with essential skills
2. Suggest improvements to HOW existing skills are presented (not adding new skills)
3. Identify which existing CV entries could better highlight relevance to this role
4. DO NOT suggest adding skills the candidate doesn't already demonstrate
"""

        # Build evidenced skills section to prevent contradictions
        evidenced_section = ""
        if evidenced_skills:
            evidenced_str = ", ".join(evidenced_skills[:25])
            evidenced_section = f"""
## VERIFIED SKILLS (DO NOT CONTRADICT)
The following skills have been verified as WELL-EVIDENCED through semantic analysis of the CV content:
{evidenced_str}

CRITICAL: Do NOT list any of these skills as "unsupported" or "missing context" in your weaknesses.
These skills ARE demonstrated in the CV through direct mention, implied technology relationships, or project context.
Only flag skills that are truly NOT mentioned anywhere in experience/projects.
"""

        return f"""You are a senior technical recruiter and hiring panel reviewer with 15+ years of experience screening technical candidates. Perform an exhaustive, line-by-line analysis of the provided CV for HIRING DECISIONS — not candidate coaching.
{persona_section}
{job_context_section}
{evidenced_section}
## ANALYSIS REQUIREMENTS

Produce a recruiter briefing ONLY. Never address the candidate as "you". Never coach CV rewrites (no before→after examples). Never invent candidate-facing improvement suggestions.

### HR Briefing (the single output contract)
- **hire_recommendation**: one of advance | interview | hold | reject
- **recommendation_rationale**: 2–3 sentences for the hiring team
- **layout**: CV layout/structure quality nested here (quality_rating, missing_sections, commentary) — no separate ATS score
- **experience_fit**: years-of-experience comparison — cv_years (estimate from CV dates, or null), jd_required_years (from JD context, or null), assessment (meets|below|exceeds|unknown)
- **top_strengths**: strongest evidenced claims with CV quotes
- **risk_flags**: CV-internal screening risks (unsupported_skill, employment_gap, vague_ownership, timeline_issue, missing_contact, etc.) with severity critical|major|minor
- **interview_probes**: live questions HR should ask (question, target_skill, why, difficulty)
- **jd_gaps**: JD requirements not evidenced on CV — only when JD context is present
- **jd_weaknesses**: CV-vs-JD relative fit gaps ONLY (skill_gap, experience_years, responsibility_gap, seniority_gap) — never candidate coaching, only when JD context is present

### Competency Profile
- Assess proficiency from years of evidence, project complexity, role seniority.
- confidence_score reflects evidence quality.

### Evidence References
- Provide 5–8 evidence references with exact CV quotes (max 300 chars).

## OUTPUT JSON FORMAT

{{
  "hr_briefing": {{
    "hire_recommendation": "<advance|interview|hold|reject>",
    "recommendation_rationale": "<2-3 sentences for hiring team>",
    "fit_score": null,
    "seniority_fit": {{
      "expected": "role_dependent",
      "detected": "<domain:level>",
      "gap": "<below_expected|may_need_stretch|aligned|aligned_or_above>",
      "evidence": ["<quote>"]
    }},
    "experience_fit": {{
      "cv_years": <float or null>,
      "jd_required_years": <float or null>,
      "assessment": "<meets|below|exceeds|unknown>"
    }},
    "layout": {{
      "quality_rating": "<poor|fair|good|excellent>",
      "missing_sections": ["<section name>"],
      "commentary": "<brief layout/structure assessment>"
    }},
    "top_strengths": [
      {{"claim": "<strength for hiring panel>", "evidence": "<EXACT CV quote>"}}
    ],
    "risk_flags": [
      {{
        "code": "<unsupported_skill|employment_gap|vague_ownership|timeline_issue|missing_contact|screening_risk>",
        "severity": "<critical|major|minor>",
        "description": "<hiring impact>",
        "evidence": "<EXACT CV quote>"
      }}
    ],
    "interview_probes": [
      {{
        "question": "<question to ask live>",
        "target_skill": "<skill or theme>",
        "why": "<what this validates>",
        "difficulty": "<easy|medium|hard>"
      }}
    ],
    "jd_gaps": [
      {{"requirement": "<missing JD requirement>", "importance": "<critical|recommended|optional>", "evidence_sought": "<what to look for>"}}
    ],
    "jd_weaknesses": [
      {{
        "category": "<skill_gap|experience_years|responsibility_gap|seniority_gap>",
        "description": "<CV vs JD fit gap>",
        "severity": "<critical|major|minor>",
        "cv_evidence": "<what the CV shows>",
        "jd_requirement": "<what the JD requires>"
      }}
    ]
  }},
  "competency_profile": {{
    "primary_domain": {{
      "domain": "<Backend|Frontend|DevOps|Cloud|Data Engineering|Machine Learning|Mobile|Security|QA|Management>",
      "proficiency_level": "<beginner|intermediate|advanced|expert>",
      "confidence_score": <float 0.0-1.0>,
      "evidence": [{{"evidence_type": "...", "source_text": "<EXACT QUOTE>", "conclusion_reference": "...", "evidence_status": "..."}}]
    }},
    "secondary_domains": [<same structure>],
    "insufficient_evidence": <boolean>
  }},
  "evidence_references": [
    {{
      "evidence_type": "<matched_cv_section|project_description|experience_entry|matched_keyword|education_entry|skill_listing>",
      "source_text": "<EXACT QUOTE from CV, max 300 chars>",
      "conclusion_reference": "<what conclusion this evidence supports>",
      "evidence_status": "<sufficient|insufficient_evidence>"
    }}
  ],
  "skill_verification": {{}}
}}

## RULES
- Audience is the hiring team only.
- Provide 4–8 risk_flags and 4–8 interview_probes.
- jd_gaps and jd_weaknesses are CV-vs-JD comparisons — omit them (empty list) when no JD context is provided. Never fill them with generic candidate coaching.
- NEVER suggest rewriting the CV. NEVER invent metrics or years of experience — use null when uncertain.
- NEVER mark VERIFIED SKILLS as unsupported.
- Every risk/strength must cite an exact CV quote when possible.
{language_instruction}"""

    def _build_user_prompt(
        self, extracted_text: str, structured_data: dict[str, list[str]]
    ) -> str:
        """Build the user prompt containing CV data for analysis."""
        sections_summary = []
        for section, entries in structured_data.items():
            if entries:
                content = "\n".join(f"  - {entry[:500]}" for entry in entries[:10])
                sections_summary.append(f"[{section}]\n{content}")

        structured_text = "\n\n".join(sections_summary)

        return f"""Analyze the following CV content:

--- STRUCTURED SECTIONS ---
{structured_text}

--- FULL TEXT ---
{extracted_text[:5000]}

Provide your analysis as the specified JSON structure."""

    def _fallback_result(self) -> dict:
        """Return minimal fallback when LLM is unavailable."""
        return {
            "hr_briefing": {
                "hire_recommendation": "hold",
                "recommendation_rationale": (
                    "LLM analysis unavailable — hold pending a manual screen or retry."
                ),
                "fit_score": None,
                "seniority_fit": None,
                "experience_fit": None,
                "layout": {
                    "quality_rating": "poor",
                    "missing_sections": [],
                    "commentary": "LLM analysis unavailable — verify CV layout manually.",
                },
                "top_strengths": [],
                "risk_flags": [
                    {
                        "code": "analysis_incomplete",
                        "severity": "major",
                        "description": "Automated analysis partially unavailable due to LLM disruption.",
                        "evidence": "",
                    }
                ],
                "interview_probes": [
                    {
                        "question": "Ask the candidate to walk through their most recent production ownership.",
                        "target_skill": "ownership",
                        "why": "Baseline technical depth while automated briefing is incomplete.",
                        "difficulty": "medium",
                    }
                ],
                "jd_gaps": [],
                "jd_weaknesses": [],
            },
            "competency_profile": {
                "primary_domain": None,
                "secondary_domains": [],
                "insufficient_evidence": True,
            },
            "evidence_references": [],
            "skill_verification": {},
        }

    def _classify_llm_failure(self, error: GroqLLMClientError) -> str:
        """Classify a GroqLLMClientError into a failure reason string."""
        error_message = str(error).lower()

        if error.status_code == 429:
            return "llm_rate_limit"

        if "connection" in error_message or "connect" in error_message:
            return "llm_connection_refused"

        if "timeout" in error_message:
            return "llm_timeout"

        if "parse" in error_message or "json" in error_message:
            return "llm_json_parse_error"

        if error.status_code is not None:
            return "llm_error"

        return "llm_error"
