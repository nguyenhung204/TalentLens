"""ATS Scorer — evaluates ATS compatibility with RAG-grounded knowledge."""

from __future__ import annotations

import logging

from ..groq_client import GroqLLMClient
from ..preprocessing.models import PreprocessedCV
from ..rag import ATSKnowledgeStore
from .models import ATSResult

logger = logging.getLogger(__name__)


async def score_ats(
    groq_client: GroqLLMClient,
    preprocessed: PreprocessedCV,
    knowledge_store: ATSKnowledgeStore | None = None,
) -> ATSResult:
    """Score ATS compatibility using RAG-grounded standards."""

    section_count = sum([
        1 if preprocessed.contact_info else 0,
        1 if preprocessed.summary else 0,
        1 if preprocessed.skills else 0,
        1 if preprocessed.experience_sections else 0,
        1 if preprocessed.education else 0,
        1 if preprocessed.project_sections else 0,
    ])

    # Retrieve grounded ATS standards from knowledge base
    ats_context = ""
    keyword_context = ""
    if knowledge_store:
        ats_context = knowledge_store.get_ats_context(
            preprocessed.target_role, preprocessed.skills
        )
        keyword_context = knowledge_store.get_keyword_context(
            preprocessed.target_role, preprocessed.skills
        )

    system_prompt = f"""You are an ATS (Applicant Tracking System) expert. Score this CV's ATS compatibility.

REFERENCE STANDARDS (use these as ground truth for scoring):
{ats_context}

KEYWORD TAXONOMY (use this to evaluate keyword coverage):
{keyword_context}

Return a JSON object:
{{
  "structure_score": <int 0-100>,
  "readability_score": <int 0-100>,
  "keyword_coverage_score": <int 0-100>,
  "commentary": "<2-3 sentences about overall ATS friendliness>"
}}

SCORING RULES (follow the reference standards above):
- structure: Score based on section presence, ordering, and formatting rules from the standards.
- readability: Score based on bullet point usage, hierarchy clarity, date consistency.
- keyword_coverage: Score based on how many role-relevant keywords from the taxonomy are present.
- Do NOT penalize MM/YYYY date format — it is standard for CVs.
- Base your scoring on the rubrics in the reference standards, not your own criteria.
"""

    user_prompt = f"""CV METADATA:
- Target role: {preprocessed.target_role}
- Sections present: {section_count}/6
- Skills count: {len(preprocessed.skills)}
- Experience entries: {len(preprocessed.experience_sections)}
- Project entries: {len(preprocessed.project_sections)}
- Date issues detected by code: {len(preprocessed.date_issues)}
- Skills list: {', '.join(preprocessed.skills[:20])}

SUMMARY:
{preprocessed.summary[:500]}
"""

    try:
        result = groq_client.generate_json(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.2,
        )

        return ATSResult(
            structure_score=int(result.get("structure_score", 75)),
            readability_score=int(result.get("readability_score", 75)),
            keyword_coverage_score=int(result.get("keyword_coverage_score", 70)),
            commentary=result.get("commentary", ""),
        )
    except Exception as e:
        logger.warning(f"ATS scorer failed: {e}")
        return ATSResult(
            structure_score=max(60, section_count * 15),
            readability_score=70,
            keyword_coverage_score=min(85, len(preprocessed.skills) * 5),
            commentary="ATS scoring partially unavailable.",
        )
