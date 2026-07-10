"""Stage 1 pipeline — orchestrates all preprocessing steps."""

from __future__ import annotations

import logging
import re

from .models import PreprocessedCV
from .date_normalizer import detect_date_issues
from .skill_cleaner import clean_skills
from .section_splitter import split_sections
from .quantifiable_detector import count_quantifiable_entries

logger = logging.getLogger(__name__)


def preprocess_cv(structured_data: dict[str, list[str]]) -> PreprocessedCV:
    """Run full Stage 1 preprocessing pipeline.

    Input: structured_data from extraction layer (skills, experience, projects, etc.)
    Output: PreprocessedCV ready for Stage 2 analysis.
    """
    skills_raw = structured_data.get("skills", [])
    experience = structured_data.get("experience", [])
    projects = structured_data.get("projects", [])
    summary_parts = structured_data.get("summary", [])
    education = structured_data.get("education", [])
    contact_info = structured_data.get("contact_info", [])

    # DEDUPLICATION: If LLM put the same entry in both experience AND projects,
    # it's a project (projects takes priority over fabricated experience).
    if experience and projects:
        experience, projects = _deduplicate_experience_projects(experience, projects)
        if not experience:
            logger.info("[STAGE1] DEDUP: All experience entries were duplicates of projects → experience cleared")

    # STRUCTURAL GUARD: If the CV text doesn't contain an explicit "Experience"
    # section header, any entries in the "experience" key are likely misclassified
    # project entries (common with 2-column CVs and LLM extraction errors).
    # Move them to projects and empty experience.
    raw_full = " ".join(experience) + " ".join(projects) + " ".join(summary_parts)
    has_explicit_experience_header = bool(re.search(
        r'\b(?:work\s+)?experience\b|\bemployment\s+history\b|\bwork\s+history\b'
        r'|\bprofessional\s+experience\b',
        raw_full, re.IGNORECASE
    ))

    if not has_explicit_experience_header and experience:
        # Check if "experience" entries look like projects (no company names, have project-like content)
        likely_projects = [e for e in experience if _looks_like_project_not_experience(e)]
        if len(likely_projects) == len(experience):
            # ALL experience entries look like projects → misclassification
            logger.info(
                f"[STAGE1] RECLASSIFY: {len(experience)} 'experience' entries moved to 'projects' "
                f"(no explicit experience header + all entries look like projects)"
            )
            projects = projects + experience
            experience = []

    # 1. Clean skills
    skills = clean_skills(skills_raw)

    # 2. Detect date issues (code-based, not LLM)
    date_issues = detect_date_issues(experience, "experience")
    date_issues += detect_date_issues(projects, "project")

    # 3. Split into section contexts
    exp_sections, proj_sections = split_sections(experience, projects)

    # 3b. DETERMINISTIC GUARD: Validate experience sections are REAL job entries.
    # Filter out phantom entries that are actually header/contact lines mistakenly
    # classified as experience by the extraction layer. A real experience entry
    # must have either: a date range, OR substantial descriptive text (>80 chars).
    exp_sections = _filter_phantom_experience(exp_sections, contact_info)

    # 4. Detect language from text
    summary_text = " ".join(summary_parts)
    all_text = summary_text + " ".join(experience) + " ".join(projects)
    language = _detect_language(all_text)

    # 5. Detect target role from summary/title
    target_role = _detect_target_role(summary_text, contact_info)

    # 6. Build raw text for skills_evaluator (experience + projects, no contact/summary)
    raw_experience_text = "\n\n".join(experience)
    raw_projects_text = "\n\n".join(projects)

    # 7. Detect quantifiable achievements (regex-based, Stage 1)
    # Run on BOTH bullet-split AND raw text to catch all cases.
    # The raw text catch handles cases where LLM groups project content
    # as single paragraphs without newlines.
    all_bullets = _extract_bullet_points(experience + projects)
    q_total, q_count, _ = count_quantifiable_entries(all_bullets)

    # Fallback: if bullet splitting yielded 0 results but raw text has metrics,
    # run detector on raw text split by sentences.
    if q_count == 0 and (raw_experience_text or raw_projects_text):
        raw_sentences = _split_into_sentences(raw_experience_text + "\n" + raw_projects_text)
        q_total_raw, q_count_raw, _ = count_quantifiable_entries(raw_sentences)
        if q_count_raw > 0:
            q_total = q_total_raw
            q_count = q_count_raw

    q_ratio = round(q_count / max(q_total, 1) * 100)

    # 8. Build SECTION PRESENCE — the single source of truth for Stage 3.
    # This is purely deterministic: code checks what sections actually exist
    # AFTER all filtering/reclassification has happened.
    from .models import SectionPresence
    section_presence = SectionPresence(
        has_contact=bool(contact_info),
        has_summary=bool(summary_text.strip()),
        has_skills=bool(skills),
        has_experience=bool(exp_sections),  # Only TRUE if validated experience entries remain
        has_education=bool(education),
        has_projects=bool(proj_sections),
        has_achievements=_has_section_in_text(all_text, ["achievements", "awards", "certifications", "honors"]),
        has_publications=_has_section_in_text(all_text, ["publications", "papers", "research"]),
        has_volunteer=_has_section_in_text(all_text, ["volunteer", "volunteering", "community"]),
    )

    logger.info(
        f"[STAGE1] Section presence: {section_presence.present_sections} | "
        f"Absent: {section_presence.absent_sections}"
    )
    logger.info(
        f"[STAGE1] Quantifiable: {q_count}/{q_total} entries = {q_ratio}%"
    )
    logger.info(
        f"[STAGE1] Final counts: exp_sections={len(exp_sections)}, "
        f"proj_sections={len(proj_sections)}, skills={len(skills)}"
    )

    return PreprocessedCV(
        language=language,
        target_role=target_role,
        skills=skills,
        experience_sections=exp_sections,
        project_sections=proj_sections,
        summary=summary_text,
        education=education,
        contact_info=contact_info,
        date_issues=date_issues,
        raw_experience_text=raw_experience_text,
        raw_projects_text=raw_projects_text,
        raw_full_text=all_text,
        quantifiable_total=q_total,
        quantifiable_count=q_count,
        quantifiable_ratio=q_ratio,
        section_presence=section_presence,
    )


def _has_section_in_text(text: str, keywords: list[str]) -> bool:
    """Check if text contains a section header matching any of the keywords."""
    text_lower = text.lower()
    for kw in keywords:
        # Look for the keyword as a standalone header-like pattern
        if re.search(rf'\b{re.escape(kw)}\b', text_lower):
            return True
    return False


def _detect_language(text: str) -> str:
    """Detect CV language — 'vi' if Vietnamese characters detected, else 'en'."""
    # Vietnamese-specific characters
    vi_pattern = re.compile(r'[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễ'
                            r'ìíịỉĩòóọỏõôồốộổỗơờớợởỡ'
                            r'ùúụủũưừứựửữỳýỵỷỹđ]', re.IGNORECASE)
    vi_count = len(vi_pattern.findall(text[:2000]))
    return "vi" if vi_count > 10 else "en"


def _detect_target_role(summary: str, contact_info: list[str]) -> str:
    """Detect target role from summary or contact section."""
    # Check for role keywords in summary
    combined = summary + " " + " ".join(contact_info)
    combined_lower = combined.lower()

    role_keywords = {
        "backend developer": "Backend Developer",
        "frontend developer": "Frontend Developer",
        "fullstack": "Fullstack Developer",
        "devops": "DevOps Engineer",
        "data engineer": "Data Engineer",
        "mobile developer": "Mobile Developer",
        "cloud engineer": "Cloud Engineer",
        "software engineer": "Software Engineer",
        "sre": "Site Reliability Engineer",
    }

    for keyword, role in role_keywords.items():
        if keyword in combined_lower:
            return role

    return "Software Engineer"  # Default


def _extract_bullet_points(sections: list[str]) -> list[str]:
    """Split section blocks into individual bullet points for quantifiable counting.

    Only includes lines that are actual achievement/description statements.
    Excludes metadata lines (Role:, Team size:, Technologies:, Frontend:, Backend:, Website:).
    """
    bullets: list[str] = []
    bullet_pattern = re.compile(r'^[\s]*[-•*▪►→]\s*', re.MULTILINE)

    # Metadata prefixes — these are NOT achievement statements
    _METADATA_PREFIXES = re.compile(
        r'^\s*(?:role|team\s*size|technologies|tech\s*stack|frontend|backend|'
        r'website|github|source|link|stack|tools)\s*:', re.IGNORECASE
    )

    for section in sections:
        if not section.strip():
            continue
        lines = section.split("\n")
        for line in lines:
            stripped = line.strip()
            if not stripped:
                continue
            # Remove bullet prefix
            cleaned = bullet_pattern.sub("", stripped).strip()
            if not cleaned or len(cleaned) <= 15:
                continue
            # Skip metadata lines
            if _METADATA_PREFIXES.match(cleaned):
                continue
            # Skip pure URL lines
            if cleaned.startswith("http://") or cleaned.startswith("https://"):
                continue
            bullets.append(cleaned)

    # If no bullets found (single-block text), treat each section as one entry
    if not bullets:
        bullets = [s.strip() for s in sections if s.strip() and len(s.strip()) > 15]

    return bullets


def _split_into_sentences(text: str) -> list[str]:
    """Split text into sentence-like segments for quantifiable detection.

    Handles cases where LLM returns project descriptions as single paragraphs.
    Splits on sentence boundaries, commas with context, and bullet indicators.
    """
    if not text.strip():
        return []

    # Split on: period followed by space/newline, semicolons, newlines, bullet markers
    segments = re.split(r'(?<=[.;])\s+|\n+|(?<=,)\s+(?=and\s)', text)
    results = []
    for seg in segments:
        cleaned = seg.strip()
        if cleaned and len(cleaned) > 10:
            results.append(cleaned)

    return results if results else [text.strip()]


def _looks_like_project_not_experience(entry: str) -> bool:
    """Determine if an entry is likely a project, not work experience.

    Projects typically:
    - Lack a real company name (no "at Company", "| Company")
    - Mention "Role: ...", "Team size: ...", "Technologies: ..."
    - Contain GitHub/website URLs
    - Don't have standard "Company | Role | Date" header format

    Work experience typically:
    - Has "at [Company]" or "Company | Role"
    - References team management, stakeholders, clients
    - Has phrases like "responsible for", "reported to"
    """
    entry_lower = entry.lower()

    # Strong project indicators
    project_signals = [
        "role :" in entry_lower or "role:" in entry_lower,
        "team size" in entry_lower,
        "technologies :" in entry_lower or "technologies:" in entry_lower,
        "github.com" in entry_lower,
        "website :" in entry_lower or "website:" in entry_lower,
        "frontend :" in entry_lower or "backend :" in entry_lower,
        "description :" in entry_lower or "description:" in entry_lower,
        bool(re.search(r'https?://', entry)),
    ]

    # Strong experience indicators
    experience_signals = [
        " at " in entry_lower and not "at http" in entry_lower,
        "responsible for" in entry_lower,
        "reported to" in entry_lower,
        "managed a team" in entry_lower,
        bool(re.search(r'\b(?:inc|ltd|corp|company|co\.|llc|gmbh)\b', entry_lower)),
    ]

    project_score = sum(project_signals)
    experience_score = sum(experience_signals)

    # If more project signals than experience signals, it's a project
    return project_score > experience_score



def _filter_phantom_experience(
    sections: list,
    contact_info: list[str],
) -> list:
    """Filter out phantom experience entries that are actually header/contact lines.

    A VALID experience entry must satisfy ALL of:
    1. Contains a date range (M/YYYY - M/YYYY or Month YYYY - Present), OR
    2. Has substantial descriptive content (>80 chars excluding the title line), AND
    3. Does NOT consist primarily of contact info (phone, email, URLs)

    Entries that fail these checks are dropped — they are likely CV header content
    (e.g., "DevOps Engineer" title line, phone number) that the extraction layer
    mistakenly classified as experience.
    """
    from .section_splitter import _parse_entry  # noqa: avoid circular, same package

    # Build set of known contact strings to detect contamination
    contact_text_lower = " ".join(contact_info).lower()
    _CONTACT_PATTERNS = re.compile(
        r'(\+?\d[\d\s\-.]{7,15})'   # phone numbers
        r'|([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})'  # emails
        r'|(https?://\S+)'          # URLs
        r'|(linkedin\.com|github\.com|gitlab\.com)',  # social profiles
        re.IGNORECASE
    )

    # Date range pattern — must have month/year
    _DATE_RANGE = re.compile(
        r'(\d{1,2}/\d{4})\s*[-–—]\s*(\d{1,2}/\d{4}|[Pp]resent|[Cc]urrent|[Nn]ow|[Nn]ay)'
        r'|([A-Za-z]+\s+\d{4})\s*[-–—]\s*([A-Za-z]+\s+\d{4}|[Pp]resent|[Cc]urrent|[Nn]ow)',
        re.IGNORECASE,
    )

    valid_sections = []
    for section in sections:
        raw = section.raw_text.strip()

        # Check 1: Has a proper date range → likely real experience
        if _DATE_RANGE.search(raw):
            valid_sections.append(section)
            continue

        # Check 2: Substantial content (>80 chars) beyond the title line
        lines = raw.split('\n')
        content_lines = [l.strip() for l in lines[1:] if l.strip()]  # skip title
        content_text = " ".join(content_lines)

        if len(content_text) < 80:
            # Too short — likely a header/title line mistaken as experience
            continue

        # Check 3: Not primarily contact info
        contact_matches = _CONTACT_PATTERNS.findall(raw)
        # If >50% of the text is contact info patterns, it's contamination
        contact_chars = sum(len(m[0] or m[1] or m[2] or m[3]) for m in contact_matches)
        if contact_chars > len(raw) * 0.4:
            continue

        # Check 4: Contains at least one verb-like word (indicates actual work description)
        has_verb = bool(re.search(
            r'\b(managed|developed|built|created|designed|implemented|deployed|'
            r'maintained|led|architected|configured|automated|monitored|'
            r'established|reduced|increased|improved|migrated|integrated|'
            r'collaborated|coordinated|delivered|supported|optimized)\b',
            raw, re.IGNORECASE
        ))

        if has_verb and len(content_text) >= 80:
            valid_sections.append(section)
            continue

        # If none of the above, drop it — it's a phantom entry

    return valid_sections



def _deduplicate_experience_projects(
    experience: list[str], projects: list[str]
) -> tuple[list[str], list[str]]:
    """Remove experience entries that are duplicates of project entries.

    LLM sometimes puts the same content in both arrays. When overlap is detected
    (by project name or significant text similarity), the entry is kept ONLY in projects.

    Returns: (cleaned_experience, cleaned_projects)
    """
    if not experience or not projects:
        return experience, projects

    # Build a set of "fingerprints" from project entries — first 50 chars normalized
    project_fingerprints: set[str] = set()
    project_keywords: set[str] = set()
    for p in projects:
        # Normalize: lowercase, strip punctuation, first meaningful chunk
        fp = re.sub(r'[^a-z0-9\s]', '', p[:80].lower()).strip()
        project_fingerprints.add(fp[:50])

        # Extract project name (first line or text before date/pipe)
        name_match = re.match(r'^([^|:(]+)', p)
        if name_match:
            project_keywords.add(name_match.group(1).strip().lower())

    # Check each experience entry for overlap with projects
    cleaned_experience: list[str] = []
    for exp in experience:
        exp_fp = re.sub(r'[^a-z0-9\s]', '', exp[:80].lower()).strip()[:50]

        # Check 1: Direct fingerprint match
        if exp_fp in project_fingerprints:
            continue  # Duplicate — drop from experience

        # Check 2: Experience entry contains a known project name
        exp_lower = exp.lower()
        is_dup = False
        for kw in project_keywords:
            if kw and len(kw) > 5 and kw in exp_lower:
                # Project name found in experience entry text → it's the same thing
                is_dup = True
                break

        if is_dup:
            continue

        # Check 3: "Role at ProjectName" pattern — extract the "company" and check if it's a project
        at_match = re.search(r'\bat\s+(.+?)(?:\s*\(|\s*\||\s*:|\s*$)', exp, re.IGNORECASE)
        if at_match:
            alleged_company = at_match.group(1).strip().lower()
            if alleged_company in project_keywords:
                continue  # "Web developer at ProjectName" → duplicate

        cleaned_experience.append(exp)

    return cleaned_experience, projects
