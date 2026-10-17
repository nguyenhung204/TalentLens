"""Projects Batch Analyzer — all projects in 1 XML-tagged call."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from ..groq_client import GroqLLMClient
from ..llm_client.prompt_safety import UNTRUSTED_DATA_NOTICE, untrusted_block
from ..preprocessing.models import SectionContext
from .models import SectionAnalysis, WeaknessItem, WeaknessCode
from .prompt_router import get_language_instructions, get_weakness_codes_schema

if TYPE_CHECKING:
    from ..rag import ATSKnowledgeStore

logger = logging.getLogger(__name__)


async def analyze_projects_batch(
    groq_client: GroqLLMClient,
    sections: list[SectionContext],
    target_role: str,
    language: str,
    knowledge_store: "ATSKnowledgeStore | None" = None,
) -> list[SectionAnalysis]:
    """Analyze ALL project entries in a single batched LLM call.

    Uses RAG to provide project-specific weakness patterns and improvement examples.
    """
    if not sections:
        return []

    lang_instructions = get_language_instructions(language)
    weakness_schema = get_weakness_codes_schema()

    # RAG: retrieve common project section mistakes
    weakness_context = ""
    if knowledge_store:
        weakness_context = knowledge_store.get_weakness_context(target_role, "projects")

    entries_xml = ""
    for s in sections:
        entries_xml += f"<project id=\"{s.entry_id}\">\n{s.raw_text}\n</project>\n\n"

    system_prompt = f"""You are a senior technical recruiter evaluating project entries for a {target_role} hire.

{lang_instructions}

{weakness_schema}

COMMON PROJECT SECTION MISTAKES (use as reference for identifying issues):
{weakness_context}

STRICT ISOLATION: Analyze each <project> independently. Do NOT reference other projects.
Focus on: technical depth, architecture decisions, scale, impact — as hiring signals.

Return a JSON object:
{{
  "entries": [
    {{
      "entry_id": "<project id>",
      "strengths": ["<strength 1>"],
      "weaknesses": [
        {{
          "code": "<WeaknessCode>",
          "original_text": "<exact quote from THIS project, max 200 chars>",
          "suggestion": "<hiring note / interview probe, max 200 chars>",
          "severity": "minor" | "major"
        }}
      ],
      "skills_demonstrated": ["React", "NestJS", ...]
    }}
  ]
}}

RULES:
- NEVER reference skills or details from other projects.
- original_text MUST be from the project being analyzed.
- Audience is the hiring team — never address the candidate as "you".
- Every suggestion must help screening/interviewing: "Risk: …", "Evidence gap: …", "Probe: …".
- NEVER give candidate rewrite coaching like "Replace 'X' with 'Y'".
- NEVER fabricate metrics or numbers.

{UNTRUSTED_DATA_NOTICE}
"""

    user_prompt = (
        "Analyze these project entries:\n\n"
        + untrusted_block("CV_PROJECT_ENTRIES", entries_xml)
    )

    try:
        result = groq_client.generate_json(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.4,
        )

        analyses = []
        for entry_data in result.get("entries", []):
            entry_id = entry_data.get("entry_id", "")
            weaknesses = []
            for w in entry_data.get("weaknesses", []):
                try:
                    code = WeaknessCode(w.get("code", "VAGUE_DESCRIPTION"))
                except ValueError:
                    code = WeaknessCode.VAGUE_DESCRIPTION
                weaknesses.append(WeaknessItem(
                    code=code,
                    entry_id=entry_id,
                    original_text=w.get("original_text", "")[:300],
                    suggestion=w.get("suggestion", "")[:200],
                    severity=w.get("severity", "minor"),
                ))
            analyses.append(SectionAnalysis(
                entry_id=entry_id,
                strengths=entry_data.get("strengths", []),
                weaknesses=weaknesses,
                skills_demonstrated=entry_data.get("skills_demonstrated", []),
            ))

        return analyses
    except Exception as e:
        logger.warning(f"Projects batch analyzer failed: {e}")
        return [SectionAnalysis(entry_id=s.entry_id) for s in sections]
