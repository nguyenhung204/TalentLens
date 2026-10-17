"""Experience Batch Analyzer — all entries in 1 XML-tagged call."""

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


async def analyze_experience_batch(
    groq_client: GroqLLMClient,
    sections: list[SectionContext],
    target_role: str,
    language: str,
    knowledge_store: "ATSKnowledgeStore | None" = None,
) -> list[SectionAnalysis]:
    """Analyze ALL experience entries in a single batched LLM call.

    Uses RAG to provide weakness detection context from real industry standards.
    """
    if not sections:
        return []

    lang_instructions = get_language_instructions(language)
    weakness_schema = get_weakness_codes_schema()

    # RAG: retrieve common mistakes and action verb guidance
    weakness_context = ""
    if knowledge_store:
        weakness_context = knowledge_store.get_weakness_context(target_role, "experience")

    # Build XML-tagged entries
    entries_xml = ""
    for s in sections:
        entries_xml += f"<entry id=\"{s.entry_id}\">\n{s.raw_text}\n</entry>\n\n"

    system_prompt = f"""You are a senior technical recruiter evaluating work experience entries for a {target_role} hire.

{lang_instructions}

{weakness_schema}

COMMON MISTAKES AND IMPROVEMENT PATTERNS (use as reference):
{weakness_context}

STRICT ISOLATION: Analyze each <entry> independently. Do NOT reference information from other entries.
For each entry, identify strengths, weaknesses, and skills demonstrated IN THAT ENTRY ONLY.

Return a JSON object:
{{
  "entries": [
    {{
      "entry_id": "<entry id>",
      "strengths": ["<strength 1>", "<strength 2>"],
      "weaknesses": [
        {{
          "code": "<WeaknessCode>",
          "original_text": "<exact quote from THIS entry, max 200 chars>",
          "suggestion": "<hiring note / interview probe, max 200 chars>",
          "severity": "minor" | "major"
        }}
      ],
      "skills_demonstrated": ["Node.js", "Docker", ...]
    }}
  ]
}}

RULES:
- Audience is the hiring team — never address the candidate as "you".
- Every suggestion must help a recruiter screen or interview: risk, evidence gap, or probe.
- Format: "Risk: …" / "Evidence gap: …" / "Probe in interview: …"
- NEVER fabricate metrics or numbers.
- NEVER give candidate rewrite coaching like "Replace 'X' with 'Y'".
- original_text MUST be an exact quote from the entry being analyzed.
- Each entry is analyzed in complete isolation.

{UNTRUSTED_DATA_NOTICE}
"""

    user_prompt = (
        "Analyze these experience entries:\n\n"
        + untrusted_block("CV_EXPERIENCE_ENTRIES", entries_xml)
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
        logger.warning(f"Experience batch analyzer failed: {e}")
        return [SectionAnalysis(entry_id=s.entry_id) for s in sections]
