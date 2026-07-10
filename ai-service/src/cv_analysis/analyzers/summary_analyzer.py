"""Summary Analyzer — context-aware analysis of summary + CV classification."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from ..groq_client import GroqLLMClient
from .models import SummaryResult, WeaknessItem, WeaknessCode
from .prompt_router import get_language_instructions, get_weakness_codes_schema

if TYPE_CHECKING:
    from ..rag import ATSKnowledgeStore

logger = logging.getLogger(__name__)


async def analyze_summary(
    groq_client: GroqLLMClient,
    summary: str,
    target_role: str,
    experience_count: int,
    language: str,
    skills: list[str] | None = None,
    project_names: list[str] | None = None,
    experience_highlights: list[str] | None = None,
    knowledge_store: "ATSKnowledgeStore | None" = None,
) -> SummaryResult:
    """Analyze summary section with full CV context awareness.

    Unlike pure isolation, the summary analyzer receives:
    - The candidate's actual skill list (from Stage 1)
    - Project/experience names (so it knows what's already detailed below)

    This prevents blind suggestions like "describe your projects" when
    the CV already has extensive project descriptions.
    """
    lang_instructions = get_language_instructions(language)
    weakness_schema = get_weakness_codes_schema()

    # Build context snippet for the LLM
    skills_context = ""
    if skills:
        top_skills = skills[:15]
        skills_context = f"\nCANDIDATE'S ACTUAL SKILLS (from CV body): {', '.join(top_skills)}"

    projects_context = ""
    if project_names:
        projects_context = f"\nPROJECTS ALREADY DETAILED IN CV: {', '.join(project_names)}"

    exp_context = ""
    if experience_highlights:
        exp_context = f"\nEXPERIENCE ALREADY DETAILED IN CV: {', '.join(experience_highlights[:3])}"

    # RAG: retrieve action verbs and writing quality guidance
    rag_context = ""
    if knowledge_store:
        rag_context = knowledge_store.get_action_verbs_context(target_role)

    system_prompt = f"""You are a senior technical CV coach. Analyze the Summary/Objective section.

{lang_instructions}

{weakness_schema}

WRITING QUALITY REFERENCE (use these as examples of strong phrasing):
{rag_context}

CONTEXT: You have access to what the candidate ALREADY wrote in other sections.
Use this to give PERSONALIZED suggestions, not generic advice.
{skills_context}
{projects_context}
{exp_context}

Return a JSON object:
{{
  "cv_type": "PROJECT_BASED" or "EXPERIENCE_BASED",
  "quality_rating": "poor" | "fair" | "good" | "excellent",
  "weaknesses": [
    {{
      "code": "<WeaknessCode enum>",
      "original_text": "<exact quote from summary, max 200 chars>",
      "suggestion": "<personalized actionable fix, max 200 chars>",
      "severity": "minor" | "major"
    }}
  ]
}}

CV TYPE CLASSIFICATION:
- EXPERIENCE_BASED: CV has formal employment (experience_count > 0)
- PROJECT_BASED: Only projects, no formal jobs (experience_count = 0)

CRITICAL RULES FOR SUGGESTIONS:
1. NEVER suggest "add project details" or "describe technologies" if the candidate ALREADY has detailed projects/experience in their CV body. Their summary is a SUMMARY — it's supposed to be brief.
2. Instead, suggest pulling SPECIFIC keywords from their actual skills into the summary.
   - GOOD: "Replace generic 'various frameworks' with your strongest: NestJS, Kafka, Redis"
   - BAD: "Describe specific projects and technologies used"
3. Every suggestion must reference the candidate's ACTUAL skills/projects by name.
4. NEVER fabricate metrics, scores, or examples. No "e.g." with invented content.
5. Focus on: keyword optimization, role alignment, removing filler phrases.
6. If the summary already mentions specific technologies that match the candidate's skills, rate it higher — don't penalize brevity.
"""

    user_prompt = f"""Analyze this CV summary for a {target_role} position:

SUMMARY TEXT:
{summary if summary else "(No summary provided)"}

experience_count={experience_count}
"""

    try:
        result = groq_client.generate_json(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.3,
        )

        weaknesses = []
        for w in result.get("weaknesses", []):
            try:
                code = WeaknessCode(w.get("code", "GENERIC_SUMMARY"))
            except ValueError:
                code = WeaknessCode.GENERIC_SUMMARY
            weaknesses.append(WeaknessItem(
                code=code,
                entry_id="summary",
                original_text=w.get("original_text", "")[:300],
                suggestion=w.get("suggestion", "")[:200],
                severity=w.get("severity", "minor"),
            ))

        return SummaryResult(
            cv_type=result.get("cv_type", "EXPERIENCE_BASED"),
            quality_rating=result.get("quality_rating", "fair"),
            weaknesses=weaknesses,
            suggestions=result.get("suggestions", []),
        )
    except Exception as e:
        logger.warning(f"Summary analyzer failed: {e}")
        return SummaryResult(
            cv_type="EXPERIENCE_BASED" if experience_count > 0 else "PROJECT_BASED",
            quality_rating="fair",
        )
