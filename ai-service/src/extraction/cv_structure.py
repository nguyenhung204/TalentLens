"""CV structured-data extraction (LLM primary, regex fallback)."""

from __future__ import annotations

import logging
import re

logger = logging.getLogger(__name__)

# Section header patterns for identifying CV structure
SKILLS_HEADERS = re.compile(
    r"^(?:skills?|technical\s+skills?|core\s+competenc(?:ies|y)|"
    r"technologies|tech\s+stack|proficienc(?:ies|y)|expertise)\s*:?\s*$",
    re.IGNORECASE | re.MULTILINE,
)

EXPERIENCE_HEADERS = re.compile(
    r"^(?:(?:work\s+)?experience|employment(?:\s+history)?|"
    r"professional\s+experience|career\s+history|work\s+history)\s*:?\s*$",
    re.IGNORECASE | re.MULTILINE,
)

EDUCATION_HEADERS = re.compile(
    r"^(?:education|academic(?:\s+background)?|qualifications?|"
    r"degrees?|certifications?(?:\s+(?:and|&)\s+education)?|"
    r"education\s+(?:and|&)\s+certifications?|"
    r"học\s+vấn|trình\s+độ\s+học\s+vấn)\s*:?\s*$",
    re.IGNORECASE | re.MULTILINE,
)

PROJECTS_HEADERS = re.compile(
    r"^(?:projects?|personal\s+projects?|side\s+projects?|"
    r"dự\s+án)\s*:?\s*$",
    re.IGNORECASE | re.MULTILINE,
)

SUMMARY_HEADERS = re.compile(
    r"^(?:summary|objective|profile|about(?:\s+me)?|"
    r"professional\s+summary|career\s+objective|"
    r"tóm\s+tắt|mục\s+tiêu)\s*:?\s*$",
    re.IGNORECASE | re.MULTILINE,
)

# All section headers used to detect section boundaries
ALL_SECTION_HEADERS = re.compile(
    r"^(?:skills?|technical\s+skills?|core\s+competenc(?:ies|y)|"
    r"technologies|tech\s+stack|proficienc(?:ies|y)|expertise|"
    r"(?:work\s+)?experience|employment(?:\s+history)?|"
    r"professional\s+experience|career\s+history|work\s+history|"
    r"education|academic(?:\s+background)?|qualifications?|"
    r"degrees?|certifications?(?:\s+(?:and|&)\s+education)?|"
    r"summary|objective|profile|about(?:\s+me)?|"
    r"projects?|publications?|references?|hobbies|interests|"
    r"languages?|volunteer(?:ing)?|awards?|achievements?)\s*:?\s*$",
    re.IGNORECASE | re.MULTILINE,
)


def extract_structured_data(text: str) -> dict[str, list[str]]:
    """Extract structured sections from CV text using LLM.

    Uses Groq LLM to intelligently parse CV text into structured sections,
    handling various formats and layouts that regex cannot reliably match.

    Falls back to regex-based extraction if LLM is unavailable.
    """
    try:
        return extract_with_llm(text)
    except Exception as e:
        logger.warning(f"LLM extraction failed, falling back to regex: {e}")
        return extract_with_regex(text)


def extract_with_llm(text: str) -> dict[str, list[str]]:
    """Use Groq LLM (via GroqLLMClient) to extract structured CV data.

    Uses the shared GroqLLMClient so the full fallback chain (gpt-oss-120b →
    gpt-oss-20b → qwen3.6-27b → OpenAI gpt-4o-mini) applies automatically,
    instead of a single-shot httpx call that fails silently on 400/429.
    """
    import os

    from cv_analysis.groq_client import GroqLLMClient

    api_key = os.environ.get("GROQ_API_KEY", "")
    if not api_key:
        raise RuntimeError("GROQ_API_KEY not set")

    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()

    # Disable strict json_object mode for CV extraction: Vietnamese Unicode
    # and certain CV layouts cause Groq to return an empty generation when
    # json_object is enforced (json_validate_failed / failed_generation: "").
    # The GroqLLMClient already extracts the JSON block from free-form text
    # via _parse_json_content, so this is safe and more robust.
    client = GroqLLMClient(
        api_key=api_key,
        openai_api_key=openai_key if openai_key.startswith("sk-") else None,
        use_json_response_format=False,
    )

    system_prompt = """You are a CV/resume parser. Extract structured data from the provided CV text.
Return a JSON object with these keys, each containing a list of strings:

{
  "contact_info": ["candidate's full name (ALWAYS the first item)", "email address", "phone number", "location", "linkedin/portfolio URLs"],
  "summary": ["the full professional summary/objective paragraph(s)"],
  "skills": ["skill or technology name"],
  "experience": ["one string per job/role containing: company name, role title, date range, and all bullet points for that role joined together"],
  "education": ["one string per education entry with institution, degree, GPA, dates"],
  "projects": ["one string per project containing: project name, tech stack, date range, and all descriptions/bullet points for that project"]
}

CRITICAL RULES FOR EXPERIENCE vs PROJECTS:
- "experience" is ONLY for real employment at a REAL COMPANY/ORGANIZATION (e.g., "Google", "Shopify", "FPT Software").
- "projects" is for personal projects, academic projects, side projects, or freelance work.
- If the CV has a section header called "PROJECT" or "PROJECTS" — those entries go in "projects", NEVER in "experience".
- If an entry has "Role: Web developer" or "Team size: 2" — it is a PROJECT, not experience.
- If an entry has GitHub links, "Frontend:", "Backend:", "Technologies:" labels — it is a PROJECT.
- NEVER put the same entry in BOTH experience AND projects. Each entry goes in exactly ONE category.
- NEVER fabricate "at" relationships. If the CV says "Role: Web developer" for a project named "Attendance System", do NOT write "Web developer at Attendance System". Write it as a project entry instead.
- When in doubt, put it in "projects". Only use "experience" when you can identify a REAL company name.

RULES FOR SKILLS EXTRACTION:
- Parse the skills section and extract each distinct technology/tool/methodology name.
- When CV uses format "Category: item1, item2, item3" → extract each item individually: ["item1", "item2", "item3"]
- When CV uses format "Docker (containers, images, volumes)" → extract ONLY the main technology: ["Docker"]
- When CV uses format "Git: branching, merging" → extract ONLY: ["Git"]
- Acceptable skill names: technology names, programming languages, frameworks, tools, methodologies, concepts.
- NOT acceptable: sub-features, generic words, or parenthetical details.

OTHER RULES:
- For "experience": Group all bullet points under the same job together as one entry. Format: "Company | Role | Date range: description bullets"
- For "projects": Group all descriptions under the same project together. Format: "Project Name | Date range: description bullets"
- For "contact_info": Extract email, phone, location, portfolio/github URLs as separate items.
- Include ALL content from the CV. Do not skip or summarize anything.
- Return ONLY valid JSON. No explanation or markdown."""

    parsed = client.generate_json(
        system_prompt=system_prompt,
        user_prompt=f"Parse this CV:\n\n{text[:6000]}",
        temperature=0.1,
        max_tokens=4096,
    )

    result: dict[str, list[str]] = {}
    for key in ["contact_info", "summary", "skills", "experience", "education", "projects"]:
        val = parsed.get(key, [])
        if isinstance(val, list):
            result[key] = [str(item) for item in val if item]
        elif isinstance(val, str):
            result[key] = [val] if val else []
        else:
            result[key] = []

    logger.info(
        f"LLM extraction: skills={len(result['skills'])}, "
        f"experience={len(result['experience'])}, "
        f"education={len(result['education'])}, "
        f"projects={len(result['projects'])}"
    )
    logger.info(f"[LLM-PARSE] contact_info: {result.get('contact_info', [])}")
    logger.info(f"[LLM-PARSE] summary: {result.get('summary', [])}")
    logger.info(f"[LLM-PARSE] skills: {result.get('skills', [])}")
    logger.info(f"[LLM-PARSE] experience count={len(result.get('experience', []))}:")
    for i, e in enumerate(result.get("experience", [])):
        logger.info(f"  [EXP {i}]: {e}")
    logger.info(f"[LLM-PARSE] projects count={len(result.get('projects', []))}:")
    for i, p in enumerate(result.get("projects", [])):
        logger.info(f"  [PROJ {i}]: {p}")
    logger.info(f"[LLM-PARSE] education: {result.get('education', [])}")
    return result


def extract_with_regex(text: str) -> dict[str, list[str]]:
    """Fallback: regex-based section extraction."""
    return {
        "skills": extract_section(text, SKILLS_HEADERS),
        "experience": extract_section(text, EXPERIENCE_HEADERS),
        "education": extract_section(text, EDUCATION_HEADERS),
        "projects": extract_section(text, PROJECTS_HEADERS),
        "summary": extract_section(text, SUMMARY_HEADERS),
        "contact_info": extract_contact_info(text),
    }


def extract_section(text: str, header_pattern: re.Pattern[str]) -> list[str]:
    """Extract content from a section identified by its header pattern.

    Finds the section header in the text, then captures content until the
    next section header or end of text.
    """
    lines = text.split("\n")
    result_lines: list[str] = []
    in_section = False

    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue

        # Check if this line is the target section header
        if header_pattern.match(stripped):
            in_section = True
            continue

        # Check if we've hit another section header (end of current section)
        if in_section and ALL_SECTION_HEADERS.match(stripped):
            break

        # Collect lines within the target section
        if in_section:
            # Clean up bullet points and list markers
            cleaned = re.sub(r"^[\s•\-\*\u2022\u2023\u25E6\u2043\u2219]+", "", stripped)
            cleaned = cleaned.strip()
            if cleaned:
                result_lines.append(cleaned)

    return result_lines


def extract_contact_info(text: str) -> list[str]:
    """Extract contact information (email, phone) from CV text."""
    contacts: list[str] = []
    # Email pattern
    emails = re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", text)
    contacts.extend(emails)
    # Phone pattern (international/Vietnamese)
    phones = re.findall(
        r"(?:\+?\d{1,3}[-.\s]?)?\(?\d{2,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,4}", text
    )
    contacts.extend(phones[:2])  # Max 2 phone numbers
    return contacts
