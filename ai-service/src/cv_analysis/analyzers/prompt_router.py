"""Prompt router — selects prompt template based on language and section type."""

from __future__ import annotations


def get_language_instructions(language: str) -> str:
    """Get language-specific instructions for LLM output."""
    if language == "vi":
        return (
            "Generate ALL textual output (descriptions, hiring notes, interview probes) in Vietnamese. "
            "Preserve technical terms (programming languages, framework names, tools) in English. "
            "Audience is the hiring team / recruiter — never address the candidate as 'you'/'bạn'."
        )
    return (
        "Generate ALL output in English using professional recruiter / hiring-manager terminology. "
        "Audience is the hiring team — never address the candidate as 'you'. "
        "Prefer phrases like 'Probe in interview…', 'Risk:…', 'Evidence gap:…'."
    )


def get_weakness_codes_schema() -> str:
    """Return the WeaknessCode enum documentation for LLM prompts."""
    return """
WEAKNESS CODES (use EXACTLY these enum values):
- MISSING_QUANTIFIABLE_METRIC: Entry lacks numbers/percentages to demonstrate impact
- WEAK_ACTION_VERB: Entry starts with weak/passive verb instead of strong action verb
- VAGUE_DESCRIPTION: Entry is too generic, lacks specific technical details
- MISSING_SKILL_CONTEXT: Skill listed but not demonstrated in any entry
- BURIED_ACHIEVEMENT: Key achievement hidden in dense paragraph instead of bullet
- INCONSISTENT_FORMAT: Formatting inconsistency within this section
- GENERIC_SUMMARY: Summary too broad, doesn't target specific role
- KEYWORD_MISMATCH: Important keyword not in ATS-friendly format
- SKILL_WITHOUT_EVIDENCE: Skill claimed but zero evidence found
- MISSING_COMPANY_NAME: Work entry lacks company/organization name
- PASSIVE_LANGUAGE: Uses passive voice where active would be stronger
- DENSE_PARAGRAPH: Text block too dense, should be broken into bullets
"""
