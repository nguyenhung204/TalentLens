"""Conflict Resolver — deterministic cross-validation of Stage 2 outputs."""

from __future__ import annotations

import re

from ..analyzers.models import (
    WeaknessCode, WeaknessItem, SectionAnalysis,
    SkillsResult, ATSResult, SummaryResult,
)
from ..preprocessing.models import PreprocessedCV

# Patterns indicating LLM template leakage (fabricated metrics/placeholders)
_TEMPLATE_PATTERNS = [
    re.compile(r'\b[XY]\s*%', re.IGNORECASE),           # X%, Y%
    re.compile(r'within\s+[XY]\s+\w+', re.IGNORECASE),  # within Y timeframe
    re.compile(r'^e\.g\.\,?\s', re.IGNORECASE),          # starts with "e.g.,"
    re.compile(r'\d+%\s+(?:improvement|reduction|increase|decrease|faster|better)', re.IGNORECASE),  # fabricated metrics
    re.compile(r'\b\d{2,}(?:\+)?\s+(?:pods?|containers?|nodes?|servers?|instances?|users?|requests?|transactions?)\b', re.IGNORECASE),  # "500 pods", "100 nodes"
    re.compile(r'\b(?:automating|reducing|improving|increasing|handling)\s+\d+%', re.IGNORECASE),  # "automating 80%"
    re.compile(r'\$\d+[KMB]', re.IGNORECASE),  # "$500K", "$2M" in suggestions
]


def cross_validate(
    preprocessed: PreprocessedCV,
    cv_type: str,
    summary: SummaryResult,
    experience: list[SectionAnalysis],
    projects: list[SectionAnalysis],
    skills: SkillsResult,
    ats: ATSResult,
) -> tuple[list[WeaknessItem], SkillsResult]:
    """Run deterministic cross-validation rules on all Stage 2 outputs.

    Returns cleaned weaknesses and resolved skills.
    """
    # Collect all weaknesses from all sources
    all_weaknesses: list[WeaknessItem] = []
    all_weaknesses.extend(summary.weaknesses)
    for section in experience:
        all_weaknesses.extend(section.weaknesses)
    for section in projects:
        all_weaknesses.extend(section.weaknesses)

    # === Rule 1: Skill conflict resolution ===
    evidenced_names = {s.skill_name.lower() for s in skills.well_evidenced}

    # === Rule 1a: Direct dedup — skill in well_evidenced MUST NOT be in unsupported ===
    skills.unsupported = [
        s for s in skills.unsupported
        if s.skill_name.lower() not in evidenced_names
    ]

    # === Rule 1b: Cross-reference evidence_text — if well_evidenced evidence
    # mentions an unsupported skill by name, that skill is NOT unsupported ===
    all_evidence_text = " ".join(
        s.evidence_text.lower() for s in skills.well_evidenced if s.evidence_text
    )
    skills.unsupported = [
        s for s in skills.unsupported
        if s.skill_name.lower() not in all_evidence_text
    ]

    # === Rule 1c: Composite Skills Resolution via Skill Graph ===
    # Use SkillNormalizer's parent/child/related relationships from DB
    from ..skill_graph import SkillNormalizer
    normalizer = SkillNormalizer()

    # For each evidenced skill, also mark its parents + related as evidenced
    expanded_evidenced: set[str] = set(evidenced_names)
    for skill_name in list(evidenced_names):
        skill_id = normalizer.normalize(skill_name)
        if not skill_id:
            continue
        # Parents are evidenced if child is evidenced (GitLab CI → CI/CD)
        for parent_id in normalizer.get_parent_skills(skill_id):
            parent_skill = normalizer.get_skill(parent_id)
            if parent_skill:
                expanded_evidenced.add(parent_skill.name.lower())
                expanded_evidenced.add(parent_id.lower())
        # Related skills get a boost too
        for related_id in normalizer.get_related(skill_id):
            related_skill = normalizer.get_skill(related_id)
            if related_skill:
                expanded_evidenced.add(related_skill.name.lower())
                expanded_evidenced.add(related_id.lower())

    evidenced_names = expanded_evidenced

    # Remove SKILL_WITHOUT_EVIDENCE weaknesses for evidenced skills
    all_weaknesses = [
        w for w in all_weaknesses
        if not (
            w.code == WeaknessCode.SKILL_WITHOUT_EVIDENCE
            and w.original_text.lower() in evidenced_names
        )
    ]

    # Remove unsupported skills that are now evidenced (via graph resolution)
    skills.unsupported = [
        s for s in skills.unsupported
        if s.skill_name.lower() not in evidenced_names
        and normalizer.normalize(s.skill_name.lower()) not in {
            normalizer.normalize(e) for e in evidenced_names if normalizer.normalize(e)
        }
    ]

    # === Rule 1d: Final safety net — scan experience/projects skills_demonstrated ===
    # If any section explicitly demonstrated a skill, remove it from unsupported
    all_demonstrated: set[str] = set()
    for section in experience + projects:
        for skill in section.skills_demonstrated:
            all_demonstrated.add(skill.lower())
    skills.unsupported = [
        s for s in skills.unsupported
        if s.skill_name.lower() not in all_demonstrated
    ]

    # === Rule 1e: Deterministic text scan — search raw CV text for skill names ===
    # This is the ULTIMATE guardrail: if a skill name appears anywhere in the
    # raw experience/projects text, it CANNOT be "unsupported" regardless of
    # what the LLM decided. Pure code, zero LLM dependency.
    raw_text_lower = (
        preprocessed.raw_experience_text.lower() + " "
        + preprocessed.raw_projects_text.lower() + " "
        + " ".join(preprocessed.skills).lower()
    )
    skills.unsupported = [
        s for s in skills.unsupported
        if s.skill_name.lower() not in raw_text_lower
    ]

    # === Rule 1f: Skill Ontology — implicit evidence via domain terms ===
    # When CV mentions domain-specific terms that PROVE a parent skill exists,
    # remove the parent from unsupported. This handles "VPC" → AWS, etc.
    _SKILL_ONTOLOGY: dict[str, list[str]] = {
        "aws": ["vpc", "ec2", "s3", "iam", "lambda", "cloudformation",
                "cloudwatch", "route 53", "elastic", "ebs", "rds",
                "dynamodb", "sqs", "sns", "ecs", "eks", "fargate"],
        "ec2": ["vpc", "security group", "elastic ip", "ami"],
        "s3": ["bucket", "object storage"],
        "iam": ["role", "policy", "permission boundary"],
        "gcp": ["gke", "cloud run", "bigquery", "cloud storage"],
        "azure": ["azure devops", "blob storage", "aks"],
        "docker": ["dockerfile", "container", "docker compose", "docker-compose"],
        "kubernetes": ["k8s", "kubectl", "helm", "pod", "deployment", "ingress"],
        "linux": ["ubuntu", "centos", "debian", "rhel", "bash", "systemd",
                  "linux-based", "unix"],
        "ubuntu": ["apt", "apt-get", "dpkg"],
        "centos": ["yum", "rpm", "dnf"],
        "nginx": ["reverse proxy", "load balancer", "upstream"],
        "ci/cd": ["gitlab ci", "github actions", "jenkins", "argocd",
                  "continuous integration", "continuous delivery", "pipeline"],
        "networking": ["dns", "tcp", "udp", "vpn", "wireguard", "firewall",
                       "subnet", "vlan", "routing"],
    }
    for skill_item in list(skills.unsupported):
        skill_lower = skill_item.skill_name.lower()
        indicators = _SKILL_ONTOLOGY.get(skill_lower, [])
        if indicators and any(ind in raw_text_lower for ind in indicators):
            skills.unsupported.remove(skill_item)

    # === Rule 2: CV_TYPE guard ===
    # If LLM classified as PROJECT_BASED, drop company penalties
    if cv_type == "PROJECT_BASED":
        all_weaknesses = [
            w for w in all_weaknesses
            if w.code != WeaknessCode.MISSING_COMPANY_NAME
        ]

    # === Rule 2b: UNIVERSAL SECTION PRESENCE GUARD ===
    # The single source of truth: preprocessed.section_presence tells us
    # EXACTLY which sections this CV has. Any weakness targeting an ABSENT
    # section is hallucinated by the LLM and must be purged.
    # This replaces all section-specific hardcoded checks.
    absent = preprocessed.section_presence.absent_sections
    if absent:
        all_weaknesses = [
            w for w in all_weaknesses
            if not _weakness_targets_absent_section(w, absent)
        ]

    # === Rule 2c: Universal phantom company filter ===
    # Drop ANY weakness referencing fabricated company entries, regardless of cv_type.
    # Patterns: "no company mentioned", "unknown company", "at (no company", etc.
    _PHANTOM_PATTERNS = ["no company", "unknown company", "company not specified",
                         "company not mentioned", "unspecified company",
                         "at unknown", "(no company"]
    all_weaknesses = [
        w for w in all_weaknesses
        if not any(
            p in (w.original_text.lower() + " " + w.suggestion.lower())
            for p in _PHANTOM_PATTERNS
        )
    ]

    # === Rule 2d: Contact info contamination filter ===
    # If a weakness original_text contains phone numbers, emails, or URLs,
    # it means the LLM grabbed header/contact data and treated it as
    # experience content. These are always hallucinated — drop them.
    _CONTACT_CONTAMINATION = re.compile(
        r'(\+?\d[\d\s\-.]{7,15}\d)'   # phone numbers (8+ digits)
        r'|([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})'  # emails
        r'|(https?://\S+)'            # URLs
        r'|(linkedin\.com|github\.com|gitlab\.com|portfolio)',  # social/portfolio
        re.IGNORECASE,
    )
    all_weaknesses = [
        w for w in all_weaknesses
        if not _CONTACT_CONTAMINATION.search(w.original_text)
    ]

    # === Rule 3: Date weakness — only keep if Stage 1 code detected real issues ===
    if not preprocessed.date_issues:
        all_weaknesses = [
            w for w in all_weaknesses
            if w.code != WeaknessCode.INCONSISTENT_FORMAT
        ]

    # === Rule 4: Remove MISSING_SKILL_CONTEXT for skills that ARE demonstrated ===
    # Collect all skills_demonstrated from experience + projects
    demonstrated_skills: set[str] = set()
    for section in experience + projects:
        for skill in section.skills_demonstrated:
            demonstrated_skills.add(skill.lower())

    all_weaknesses = [
        w for w in all_weaknesses
        if not (
            w.code == WeaknessCode.MISSING_SKILL_CONTEXT
            and any(s.lower() in w.original_text.lower() for s in demonstrated_skills)
        )
    ]

    # === Rule 5: Drop MISSING_QUANTIFIABLE_METRIC if Stage 1 code detected metrics ===
    if preprocessed.quantifiable_ratio >= 50:
        all_weaknesses = [
            w for w in all_weaknesses
            if w.code != WeaknessCode.MISSING_QUANTIFIABLE_METRIC
        ]

    # === Rule 6: Filter false WEAK_ACTION_VERB for valid tech verbs ===
    # These verbs are STANDARD professional terms in IT/DevOps — not "weak"
    # Only TRULY weak verbs should trigger this weakness
    _ACTUALLY_WEAK_VERBS = {
        "used", "did", "helped", "assisted", "participated",
        "was responsible for", "worked on", "handled", "dealt with",
        "involved in", "contributed", "supported", "aided",
        "eager to", "passionate about", "familiar with",
    }
    # Design pattern / architecture terms — if text mentions these,
    # verbs like "Applied" or "Implemented" are CORRECT, not weak
    _PATTERN_KEYWORDS = {
        "pattern", "repository", "cqrs", "outbox", "singleton", "factory",
        "observer", "strategy", "decorator", "adapter", "facade", "proxy",
        "mediator", "saga", "event sourcing", "ddd", "clean architecture",
        "hexagonal", "microservice", "monorepo", "module",
    }
    all_weaknesses = [
        w for w in all_weaknesses
        if not (
            w.code == WeaknessCode.WEAK_ACTION_VERB
            and (
                # Drop if text does NOT contain any truly weak verb
                not any(weak in w.original_text.lower() for weak in _ACTUALLY_WEAK_VERBS)
                # OR drop if text mentions design patterns (Applied Pattern is correct)
                or any(kw in w.original_text.lower() for kw in _PATTERN_KEYWORDS)
            )
        )
    ]

    # === Rule 7: Deduplicate weaknesses with same code + similar text ===
    seen: set[tuple[str, str]] = set()
    deduped: list[WeaknessItem] = []
    for w in all_weaknesses:
        key = (w.code.value, w.original_text[:50].lower())
        if key not in seen:
            seen.add(key)
            deduped.append(w)
    all_weaknesses = deduped

    # === Rule 8: Filter LLM template leakage (fabricated metrics/placeholders) ===
    all_weaknesses = [
        w for w in all_weaknesses
        if not any(p.search(w.suggestion) for p in _TEMPLATE_PATTERNS)
    ]

    return all_weaknesses, skills


def _weakness_targets_absent_section(w: WeaknessItem, absent_sections: set[str]) -> bool:
    """Check if a weakness references a section that doesn't exist in this CV.

    Maps entry_id prefixes and weakness codes to section names, then checks
    if that section is in the absent set.
    """
    entry_lower = w.entry_id.lower()

    # Direct entry_id prefix mapping
    _ENTRY_TO_SECTION = {
        "experience": "experience",
        "project": "projects",
        "education": "education",
        "summary": "summary",
        "skill": "skills",
        "achievement": "achievements",
        "volunteer": "volunteer",
        "publication": "publications",
    }

    for prefix, section in _ENTRY_TO_SECTION.items():
        if entry_lower.startswith(prefix) and section in absent_sections:
            return True

    # Weakness codes that are section-specific
    if w.code == WeaknessCode.MISSING_COMPANY_NAME and "experience" in absent_sections:
        return True

    # Check original_text for section references
    text_lower = w.original_text.lower() + " " + w.suggestion.lower()
    for section in absent_sections:
        # "experience" in the text when experience section is absent
        if section in text_lower:
            return True

    return False
