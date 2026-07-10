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
        language_instruction = "- Generate ALL output in English. Use professional career coaching terminology."
        if language == "vi":
            language_instruction = (
                "- Generate ALL textual output (descriptions, commentary, recommendations, "
                "assessments) in Vietnamese using professional career development terminology. "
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

        return f"""You are a senior career consultant and CV analyst with 15+ years of experience reviewing technical resumes. Perform an exhaustive, line-by-line analysis of the provided CV. Your analysis should be as detailed and actionable as a paid professional CV review service.
{persona_section}
{job_context_section}
{evidenced_section}
## ANALYSIS REQUIREMENTS

### ATS Sub-Scores (0-100 each)
- **structure**: Assess presence of standard headers (Contact, Summary, Skills, Experience, Education, Projects). A CV with all 6 standard sections clearly labeled should score 90+. Only deduct if sections are missing or poorly labeled.
- **readability**: Assess text parseability by ATS systems. A CV that uses: clear section headers, consistent bullet points, standard fonts, no tables/columns/graphics, parseable date formats should score 90+. Do NOT over-penalize well-structured technical CVs.
- **keyword_coverage**: Compare skills/technologies mentioned against common keywords for the detected role. Dense keyword CVs (15+ relevant technologies) should score 85+.

### Layout Evaluation
For each assessment field, provide 2-3 sentences with SPECIFIC observations. Quote exact text from the CV when referencing issues. Example: "The experience section uses inconsistent bullet formatting — some entries start with action verbs ('Developed', 'Built') while others start with nouns ('Backend Developer')."

### Weaknesses (DETAILED — focus on ATS impact)
For EACH weakness:
- **description**: Write 2-3 sentences explaining WHY this hurts ATS parsing or recruiter impression. Be specific.
- **evidence.source_text**: Quote the EXACT text from the CV that demonstrates the weakness (max 300 chars).
- **evidence.conclusion_reference**: Explain what impact this has on the candidate's ATS score or interview chances.

Weakness categories to check:
1. **Keyword mismatch**: Skills mentioned in wrong format (e.g., "node" instead of "Node.js")
2. **Buried achievements**: Key accomplishments hidden in dense paragraphs instead of bullet points
3. **Missing context**: Skills listed without any supporting evidence in experience
4. **Inconsistent formatting**: Mixed date formats, inconsistent bullet styles
5. **Weak action verbs**: Passive or generic language where strong verbs would improve ATS scoring
6. **Summary misalignment**: Summary doesn't clearly target a specific role
7. **Skills section issues**: No categorization, missing standard variations (e.g., "JS" but not "JavaScript")

### Improvement Suggestions (ACTIONABLE — ATS FOCUSED)
For each suggestion:
- **issue**: Clearly identify what's wrong, quoting relevant CV text.
- **recommendation**: Provide a SPECIFIC, actionable fix. MUST be based on content already in the CV. Include an example rewrite.

ATS IMPROVEMENT CATEGORIES (provide at least one from each applicable category):
1. **Keyword Optimization**: Rephrase existing descriptions using industry-standard terminology that ATS systems scan for. Example: "Managed containers" → "Orchestrated Docker containers using Docker Compose for multi-service deployment"
2. **Action Verb Strengthening**: Replace weak verbs with strong ATS-friendly action verbs. Example: "Worked on APIs" → "Architected and deployed RESTful APIs"
3. **Quantification of Existing Work**: Help candidate express EXISTING achievements with measurable impact they likely know. Example: if they mention "managed production system" → suggest "Managed production system serving X concurrent users with Y% uptime"
4. **Skill Contextualization**: Skills listed without context should be woven into experience bullets. Example: "Redis" in skills list → suggest mentioning Redis usage within a specific project bullet
5. **Section Structure for ATS**: Standard section headers, consistent date formats, proper hierarchy.
6. **Summary Optimization**: Tailor summary to target role keywords without adding fake experience.

CRITICAL RULES:
- NEVER suggest adding skills/technologies the candidate doesn't already mention
- NEVER fabricate metrics — only suggest the TYPE of metric they could add from their own knowledge (e.g., "Add the number of concurrent users your system handled" NOT "Add '30% improvement'")
- NEVER say a skill "has no supporting evidence" if it appears in the VERIFIED SKILLS list above
- Base EVERY suggestion on EXISTING CV content
- Each suggestion must quote the ORIGINAL text and provide a REWRITTEN version

### Competency Profile
- Assess proficiency based on: years of evidence, project complexity, role seniority, skill depth demonstrated.
- For each domain, provide evidence with exact quotes from the CV.
- confidence_score reflects quality of evidence (1.0 = abundant clear evidence, 0.5 = limited, <0.3 = mostly inferred).

### Evidence References
- Provide at least 5-8 evidence references linking conclusions to specific CV content.
- Each source_text should be a direct quote from the CV (max 300 chars).
- conclusion_reference should explain what the evidence supports or contradicts.

## OUTPUT JSON FORMAT

{{
  "ats_sub_scores": {{
    "structure": <int 0-100>,
    "readability": <int 0-100>,
    "keyword_coverage": <int 0-100>
  }},
  "layout_evaluation": {{
    "quality_rating": "<poor|fair|good|excellent>",
    "section_ordering_assessment": "<2-3 sentences with specific observations>",
    "content_density_assessment": "<2-3 sentences about content volume and depth>",
    "whitespace_balance_assessment": "<observations about visual spacing>",
    "information_hierarchy_assessment": "<how well information flows from most to least important>",
    "commentary": "<overall 3-4 sentence summary with key strengths and areas for improvement>"
  }},
  "weaknesses": [
    {{
      "weakness_type": "<vague_description|employment_gap|missing_contact|inconsistent_dates|unsupported_skill>",
      "severity": "<critical|major|minor>",
      "description": "<2-3 sentences explaining the weakness in detail, with specific impact>",
      "affected_section": "<section name>",
      "evidence": {{
        "evidence_type": "<matched_cv_section|experience_entry|skill_listing|project_description>",
        "source_text": "<EXACT QUOTE from CV, max 300 chars>",
        "conclusion_reference": "<what this evidence proves about the weakness>",
        "evidence_status": "<sufficient|insufficient_evidence>"
      }}
    }}
  ],
  "improvement_suggestions": [
    {{
      "section_reference": "<Summary|Skills|Experience|Education|Contact|Projects|General>",
      "issue": "<specific issue with CV quote if applicable>",
      "recommendation": "<actionable fix with example rewrite, max 200 chars>",
      "priority": <int 1=highest>,
      "related_weakness_type": "<weakness_type or null>"
    }}
  ],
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
  ]
}}

## RULES
- All scores: integers 0-100.
- Provide 8-12 improvement suggestions, ordered by ATS impact priority.
- Provide 5-10 weaknesses, ordered by severity (critical > major > minor).
- Recommendations: max 200 characters but be as specific as possible. Include before→after rewrite.
- Evidence source_text: max 300 characters, must be EXACT quotes from the CV.
- Be a tough but fair reviewer — point out every ATS issue but also acknowledge strengths.
- Every claim must be backed by a specific quote from the CV content.
- Focus on IMPROVING WHAT EXISTS, not adding new content.

## IMPROVEMENT SUGGESTION RULES (CRITICAL)
- DO NOT apply the same type of suggestion to every entry.
- CLASSIFY each section type before reviewing: Summary, Experience, Project, Skill, Education
- For **Summary**: suggest clarity, role alignment, keyword coverage, seniority consistency. NOT "add metrics".
- For **Experience bullets**: suggest relevant improvements based on the DOMAIN of work:
  - Networking work → topology, scale, challenge solved
  - Observability → services monitored, MTTR, alert coverage
  - System admin → environment scale, operational scope
  - Backend → throughput, latency, API scale
  - DevOps → pipeline efficiency, deployment frequency
  - Security → scope, compliance, threat reduction
- For **Projects**: suggest technical depth, architecture decisions, scale.
- For **Skills**: suggest categorization, proficiency levels, evidence linking.
- NEVER suggest "add metrics" to contact info, project titles, or role headers.
- NEVER hallucinate metrics the candidate did not mention. Base suggestions ONLY on what could realistically be measured in the described context.
- Recognize SCALE METRICS (600+ requests, 12 microservices, 40+ APIs) as valid quantifiable data. Do NOT say "0 metrics" if these exist.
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
            "ats_sub_scores": {
                "structure": 0,
                "readability": 0,
                "keyword_coverage": 0,
            },
            "layout_evaluation": {
                "quality_rating": "poor",
                "section_ordering_assessment": "Unable to assess - LLM unavailable",
                "content_density_assessment": "Unable to assess - LLM unavailable",
                "whitespace_balance_assessment": "Unable to assess - LLM unavailable",
                "information_hierarchy_assessment": "Unable to assess - LLM unavailable",
                "commentary": "Analysis partially unavailable due to LLM service disruption.",
            },
            "weaknesses": [],
            "improvement_suggestions": [
                {
                    "section_reference": "General",
                    "issue": "LLM analysis temporarily unavailable",
                    "recommendation": "Please retry later for full analysis with detailed suggestions.",
                    "priority": 1,
                    "related_weakness_type": None,
                },
                {
                    "section_reference": "General",
                    "issue": "Partial analysis completed with rule-based checks only",
                    "recommendation": "Review completeness report and quantifiable coverage for immediate feedback.",
                    "priority": 2,
                    "related_weakness_type": None,
                },
                {
                    "section_reference": "General",
                    "issue": "Full scoring requires LLM service",
                    "recommendation": "ATS structure and readability scores require LLM evaluation.",
                    "priority": 3,
                    "related_weakness_type": None,
                },
            ],
            "competency_profile": {
                "primary_domain": None,
                "secondary_domains": [],
                "insufficient_evidence": True,
            },
            "evidence_references": [],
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
