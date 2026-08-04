"""Unit tests for deterministic JD-match skill evidence upgrades."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.analyzers.jd_match_analyzer import SkillEvidence
from cv_analysis.analyzers.jd_match_enrichment import (
    _entry_matches,
    _find_best_quote,
    _is_weak_evidence,
    _skill_needles,
    _upgrade_skill_evidence,
)


class _FakeResult:
    def __init__(self, skill_details: list[SkillEvidence]) -> None:
        self.skill_details = skill_details


STRUCTURED = {
    "skills": ["TypeScript", "Node.js", "MongoDB", "NestJS"],
    "experience": [
        "STS Backend Developer",
        "Developed and maintained 40+ RESTful APIs using NestJS and MongoDB",
        "Collaborated with frontend team on TypeScript shared types",
        "Built authentication service with Node.js and Redis",
    ],
    "projects": [
        "Personal blog in Next.js",
    ],
    "summary": [
        "Backend engineer focused on Node.js microservices",
    ],
}


def test_weak_evidence_patterns_detected():
    cases = [
        '"TypeScript" listed in skills',
        '"MongoDB" listed in skills and experience (STS)',
        'skills list includes "Node.js"; experience entry STS Backend Developer mentions Node.js',
        "Node.js mentioned in skills",
        "found in skills section",
        "TypeScript",
        '"TypeScript"',
        "",
    ]
    for evidence in cases:
        assert _is_weak_evidence(evidence, "TypeScript") or _is_weak_evidence(
            evidence, "Node.js"
        ) or _is_weak_evidence(evidence, "MongoDB"), evidence


def test_real_quote_not_weak():
    quote = "Developed and maintained 40+ RESTful APIs using NestJS and MongoDB"
    assert not _is_weak_evidence(quote, "MongoDB")
    assert not _is_weak_evidence(quote, "NestJS")


def test_find_best_quote_prefers_longest_experience():
    quote, section = _find_best_quote("MongoDB", STRUCTURED)
    assert section == "experience"
    assert "40+ RESTful APIs" in quote
    assert "MongoDB" in quote


def test_find_best_quote_nodejs_alias():
    quote, section = _find_best_quote("Node.js", STRUCTURED)
    assert section == "experience"
    assert "Node.js" in quote
    # Prefer concrete bullet over short title / summary.
    assert "authentication" in quote.lower() or "microservices" in quote.lower()


def test_upgrade_replaces_meta_with_cv_bullet():
    skills = [
        SkillEvidence(
            skill_name="TypeScript",
            status="matched",
            evidence='"TypeScript" listed in skills',
            source_section="skills",
            reasoning="",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="MongoDB",
            status="matched",
            evidence='"MongoDB" listed in skills and experience (STS)',
            source_section="experience",
            reasoning="",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="Node.js",
            status="matched",
            evidence=(
                'skills list includes "Node.js"; experience entry '
                "STS Backend Developer mentions Node.js"
            ),
            source_section="skills",
            reasoning="",
            suggestion="",
        ),
    ]
    result = _FakeResult(skills)
    _upgrade_skill_evidence(result, STRUCTURED)

    ts = skills[0]
    assert ts.source_section == "experience"
    assert "TypeScript" in ts.evidence
    assert "listed" not in ts.evidence.lower()
    assert "shared types" in ts.evidence.lower()

    mongo = skills[1]
    assert mongo.source_section == "experience"
    assert "40+ RESTful APIs" in mongo.evidence
    assert "listed" not in mongo.evidence.lower()

    node = skills[2]
    assert node.source_section == "experience"
    assert "mentions" not in node.evidence.lower()
    assert "skills list" not in node.evidence.lower()
    assert "Node.js" in node.evidence


def test_upgrade_preserves_strong_experience_quote():
    quote = "Developed and maintained 40+ RESTful APIs using NestJS and MongoDB"
    skill = SkillEvidence(
        skill_name="MongoDB",
        status="matched",
        evidence=quote,
        source_section="experience",
        reasoning="Strong evidence",
        suggestion="",
    )
    _upgrade_skill_evidence(_FakeResult([skill]), STRUCTURED)
    assert skill.evidence == quote
    assert skill.source_section == "experience"


def test_skills_only_falls_back_to_skills_line():
    structured = {
        "skills": ["Python, Django, FastAPI"],
        "experience": ["Led a cross-functional delivery team"],
        "projects": [],
        "summary": [],
    }
    skill = SkillEvidence(
        skill_name="Django",
        status="matched",
        evidence='"Django" listed in skills',
        source_section="skills",
        reasoning="",
        suggestion="",
    )
    _upgrade_skill_evidence(_FakeResult([skill]), structured)
    assert skill.source_section == "skills"
    assert "Django" in skill.evidence
    assert "listed" not in skill.evidence.lower()


# STS NestJS/MongoDB only — must never become Microservices / PostgreSQL evidence.
STS_BULLET = (
    "Sustainable Textile Solutions (STS) | Backend Developer (Node.js) | "
    "7/2025 - 4/2026: Developed and maintained 40+ RESTful APIs using NestJS and MongoDB"
)
ZOLO_BULLET = (
    "Zolo | Backend Developer | Built order APIs with NestJS and PostgreSQL; "
    "served 10K daily users"
)

STS_ZOLO_STRUCTURED = {
    "skills": ["Microservices", "PostgreSQL", "NestJS", "MongoDB", "Node.js"],
    "experience": [STS_BULLET, ZOLO_BULLET],
    "projects": [],
    "summary": [],
}


def test_sts_bullet_does_not_match_microservices_or_postgresql():
    assert not _entry_matches(STS_BULLET.lower(), _skill_needles("Microservices"))
    assert not _entry_matches(STS_BULLET.lower(), _skill_needles("PostgreSQL"))
    assert _entry_matches(STS_BULLET.lower(), _skill_needles("NestJS"))
    assert _entry_matches(STS_BULLET.lower(), _skill_needles("MongoDB"))

    micro = _find_best_quote("Microservices", STS_ZOLO_STRUCTURED)
    assert micro is not None
    quote, section = micro
    assert section == "skills"
    assert "STS" not in quote
    assert "NestJS" not in quote or "Microservices" in quote

    pg = _find_best_quote("PostgreSQL", STS_ZOLO_STRUCTURED)
    assert pg is not None
    quote, section = pg
    assert section == "experience"
    assert "Zolo" in quote
    assert "PostgreSQL" in quote
    assert "STS" not in quote
    assert "MongoDB" not in quote


def test_service_substring_does_not_match_solutions_company_name():
    """Bare 'service' must not hit 'Solutions' in the STS company name."""
    assert not _entry_matches(
        "Sustainable Textile Solutions (STS)".lower(),
        ["service", "services"],
    )
    assert not _entry_matches(STS_BULLET.lower(), _skill_needles("Microservices"))


def test_upgrade_rejects_sts_bullet_as_microservices_evidence():
    skill = SkillEvidence(
        skill_name="Microservices",
        status="matched",
        evidence=STS_BULLET,
        source_section="experience",
        reasoning="STS backend designed as microservices",
        suggestion="",
    )
    _upgrade_skill_evidence(_FakeResult([skill]), STS_ZOLO_STRUCTURED)
    assert "STS" not in skill.evidence or "Microservices" in skill.evidence
    assert STS_BULLET != skill.evidence
    assert "NestJS" not in skill.evidence or "Microservices" in skill.evidence
    assert skill.source_section == "skills"
    assert "Microservices" in skill.evidence


def test_upgrade_postgresql_uses_zolo_not_sts():
    # LLM wrongly cites STS NestJS/MongoDB bullet for PostgreSQL.
    skill_bad_sts = SkillEvidence(
        skill_name="PostgreSQL",
        status="matched",
        evidence=STS_BULLET,
        source_section="experience",
        reasoning="used in STS backend",
        suggestion="",
    )
    _upgrade_skill_evidence(_FakeResult([skill_bad_sts]), STS_ZOLO_STRUCTURED)
    assert "Zolo" in skill_bad_sts.evidence
    assert "PostgreSQL" in skill_bad_sts.evidence
    assert "STS" not in skill_bad_sts.evidence
    assert "MongoDB" not in skill_bad_sts.evidence
    assert skill_bad_sts.source_section == "experience"

    # Meta prose that mentions PostgreSQL but invents STS attribution.
    skill_meta = SkillEvidence(
        skill_name="PostgreSQL",
        status="matched",
        evidence="Tech stack for Zolo includes PostgreSQL; used in STS backend",
        source_section="experience",
        reasoning="",
        suggestion="",
    )
    _upgrade_skill_evidence(_FakeResult([skill_meta]), STS_ZOLO_STRUCTURED)
    assert "Zolo" in skill_meta.evidence
    assert "PostgreSQL" in skill_meta.evidence
    assert "used in STS" not in skill_meta.evidence


def test_clear_absence_evidence_strips_not_found_prose():
    from cv_analysis.analyzers.jd_match_enrichment import _clear_absence_evidence

    missing = SkillEvidence(
        skill_name="Express",
        status="missing_critical",
        evidence="No matching evidence found on the CV.",
        source_section="skills",
        reasoning="JD requires Express",
        suggestion="Ask about Express",
    )
    thin = SkillEvidence(
        skill_name="Kafka",
        status="thin",
        evidence="Mentioned messaging once; depth unclear",
        source_section="experience",
        reasoning="",
        suggestion="",
    )
    matched = SkillEvidence(
        skill_name="NestJS",
        status="matched",
        evidence="Built NestJS APIs",
        source_section="experience",
        reasoning="",
        suggestion="",
    )
    _clear_absence_evidence(_FakeResult([missing, thin, matched]))
    assert missing.evidence == ""
    assert missing.source_section == ""
    assert thin.evidence.startswith("Mentioned messaging")
    assert matched.evidence == "Built NestJS APIs"


ABSENT_CV = {
    "skills": ["TypeScript", "Node.js", "NestJS", "MongoDB"],
    "experience": [
        "Developed and maintained 40+ RESTful APIs using NestJS and MongoDB",
        "Built authentication service with Node.js and Redis",
    ],
    "projects": [],
    "summary": ["Backend engineer focused on Node.js microservices"],
}


def test_reconcile_forces_absent_skills_to_missing_not_thin():
    """GCP/GraphQL/MySQL/Express absent from CV → missing_*, empty evidence."""
    from cv_analysis.analyzers.jd_match_enrichment import enrich_deterministic

    skills = [
        SkillEvidence(
            skill_name="Express",
            status="matched",  # LLM wrongly matched
            evidence="No matching evidence found on the CV.",
            source_section="skills",
            reasoning="Express is the primary web framework expected alongside NestJS",
            suggestion="Ask about Express experience",
        ),
        SkillEvidence(
            skill_name="MySQL",
            status="thin",  # LLM wrongly called thin
            evidence="No matching evidence found on the CV.",
            source_section="",
            reasoning="Database requirement",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="GCP",
            status="missing_critical",
            evidence="Not found on the CV",
            source_section="",
            reasoning="",
            suggestion="Probe cloud experience",
        ),
        SkillEvidence(
            skill_name="GraphQL",
            status="missing_nice_to_have",
            evidence="",
            source_section="",
            reasoning="",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="AWS",
            status="matched",
            evidence="Cloud experience at STS",
            source_section="experience",
            reasoning="",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="NestJS",
            status="matched",
            evidence="listed in skills",
            source_section="skills",
            reasoning="",
            suggestion="",
        ),
    ]
    result = _FakeResult(skills)
    result.critical_gaps = [
        "Missing Express framework and MySQL database experience (core JD requirements)",
        "Thin evidence for GCP on the CV",
    ]
    result.improvements = []
    result.summary_verdict = ""
    # Minimal attrs enrich_deterministic may touch
    result.skills_score = type("S", (), {"score": 50})()
    result.skill_frequencies = []
    result.format_check = None
    result.section_presence = None
    result.tone_analysis = None
    result.content_issues = []
    result.radar_scores = None

    jd_reqs = {
        "required_skills": ["NestJS", "Express", "MySQL", "GCP", "AWS"],
        "nice_to_have_skills": ["GraphQL"],
    }
    enrich_deterministic(result, ABSENT_CV, "JD needs NestJS Express MySQL GCP", jd_reqs)

    by_name = {s.skill_name: s for s in skills}
    for name in ("Express", "MySQL", "GCP", "AWS"):
        assert by_name[name].status == "missing_critical", name
        assert by_name[name].evidence == "", name
        assert by_name[name].source_section == ""
    assert "missing entirely" in by_name["GCP"].reasoning.lower() or "thiếu hoàn toàn" in by_name["GCP"].reasoning.lower()
    assert by_name["GraphQL"].status == "missing_nice_to_have"
    assert by_name["GraphQL"].evidence == ""
    assert by_name["NestJS"].status == "matched"
    assert "NestJS" in by_name["NestJS"].evidence

    gaps_joined = " ".join(result.critical_gaps).lower()
    assert "missing from cv entirely" in gaps_joined
    assert "express" in gaps_joined
    assert "mysql" in gaps_joined
    # Must not keep contradictory “thin evidence for GCP” when GCP is missing
    assert not any("thin evidence for gcp" in g.lower() for g in result.critical_gaps)


def test_reconcile_skills_only_becomes_thin_with_quote():
    from cv_analysis.analyzers.jd_match_enrichment import _reconcile_skill_statuses

    structured = {
        "skills": ["Redis, Docker"],
        "experience": ["Built NestJS APIs with MongoDB"],
        "projects": [],
        "summary": [],
    }
    redis = SkillEvidence(
        skill_name="Redis",
        status="matched",
        evidence='"Redis" listed in skills',
        source_section="skills",
        reasoning="",
        suggestion="",
    )
    _reconcile_skill_statuses(
        _FakeResult([redis]),
        structured,
        {"required_skills": ["Redis"], "nice_to_have_skills": []},
    )
    assert redis.status == "thin"
    assert "Redis" in redis.evidence
    assert redis.source_section == "skills"


def test_align_probe_current_state_uses_missing_framing():
    from cv_analysis.analyzers.jd_match_enrichment import _align_gap_narratives
    from cv_analysis.analyzers.jd_match_analyzer import ImprovementAction

    express = SkillEvidence(
        skill_name="Express",
        status="missing_critical",
        evidence="",
        source_section="",
        reasoning="Missing Express",
        suggestion="Ask about Express",
    )
    result = _FakeResult([express])
    result.critical_gaps = []
    result.improvements = [
        ImprovementAction(
            priority=1,
            category="skills_gap",
            title="Validate Express",
            description="JD expects Express",
            current_state="No matching evidence found on the CV.",
            suggested_change="Ask for Express projects",
            impact="high",
        ),
    ]
    _align_gap_narratives(result, language="en")
    assert result.improvements[0].current_state.startswith("Missing from CV entirely")
    assert "Express" in result.improvements[0].current_state
    assert any("Missing from CV entirely" in g for g in result.critical_gaps)


def test_enrich_grounds_noisy_jd_labels_against_real_cv():
    """Partial LLM output + noisy JD names must not contradict CV presence."""
    from cv_analysis.analyzers.jd_match_enrichment import enrich_deterministic

    cv = {
        "summary": [
            "Motivated Fullstack Developer with 1+ year of experience building "
            "scalable web applications using React, Next.js, Express JS, and NestJS.",
            "Skilled in RESTful APIs, microservices, and event-driven architectures "
            "utilizing PostgreSQL, Redis, Kafka, and Docker.",
            "Passionate about Clean Code and system design, ready to leverage "
            "cloud-native (AWS) expertise to deliver high-performance solutions.",
        ],
        "skills": [
            "React", "Next.js", "Express JS", "NestJS", "PostgreSQL", "Redis",
            "Kafka", "Docker", "RESTful APIs", "Microservices", "Git", "Node JS",
            "MongoDB", "TypeScript", "AWS", "GitHub Actions", "Lambda", "SQS",
        ],
        "experience": [
            "Sustainable Textile Solutions | Fullstack Developer | Engineered "
            "pricing calculators using NestJS and PostgreSQL (Prisma ORM). "
            "Built CI/CD with GitHub Actions, Docker Compose, and Nginx.",
        ],
        "projects": [
            "BIN E-COMMERCE: Built a microservices e-commerce platform with "
            "Kafka, Redis, Socket.IO, SQS, Lambda, and S3 media pipeline.",
        ],
        "education": [],
    }
    # LLM only returned a few skills and wrongly missed ones present on CV.
    skills = [
        SkillEvidence(
            skill_name="Node.js",
            status="thin",
            evidence="Node JS",
            source_section="skills",
            reasoning="thin",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="Google Cloud Platform",
            status="missing_critical",
            evidence="",
            source_section="",
            reasoning="",
            suggestion="",
        ),
        SkillEvidence(
            skill_name="GraphQL",
            status="missing_nice_to_have",
            evidence="",
            source_section="",
            reasoning="",
            suggestion="",
        ),
    ]
    result = _FakeResult(skills)
    result.critical_gaps = ["Missing Microservices and AWS"]  # wrong
    result.improvements = []
    result.summary_verdict = "Candidate lacks microservices and AWS."  # wrong
    result.top_strengths = ["Kinh nghiệm fullstack"]
    result.skills_score = type("S", (), {"score": 50})()
    result.skill_frequencies = []
    result.format_check = None
    result.section_presence = None
    result.tone_analysis = None
    result.content_issues = []
    result.radar_scores = None

    jd_reqs = {
        "required_skills": [
            "Node.js",
            "Express",
            "NestJS",
            "TypeScript",
            "Microservices architecture",
            "RESTful API development",
            "Amazon Web Services (AWS)",
            "Google Cloud Platform",
            "MySQL",
            "PostgreSQL",
            "MongoDB",
            "Docker",
            "Kubernetes",
            "GitLab CI/CD",
        ],
        "nice_to_have_skills": ["GraphQL"],
    }
    enrich_deterministic(
        result,
        cv,
        "JD: Node Express NestJS microservices REST AWS GCP MySQL",
        jd_reqs,
        language="en",
    )

    by_name = {s.skill_name: s for s in result.skill_details}

    # Coverage: JD skills omitted by LLM must appear.
    assert "Microservices architecture" in by_name or any(
        "microservice" in n.lower() for n in by_name
    )
    assert any("REST" in n or "rest" in n.lower() for n in by_name)
    assert any("AWS" in n or "Amazon" in n for n in by_name)

    def status_for(*needles: str) -> str:
        for name, skill in by_name.items():
            if any(n.lower() in name.lower() for n in needles):
                return skill.status
        raise AssertionError(f"missing skill row for {needles}")

    assert status_for("Microservices") in ("matched", "thin")
    assert status_for("REST") in ("matched", "thin")
    assert status_for("AWS", "Amazon") in ("matched", "thin")
    assert status_for("NestJS") == "matched"
    assert status_for("PostgreSQL") in ("matched", "thin")
    assert status_for("Google Cloud", "GCP") == "missing_critical"
    assert status_for("MySQL") == "missing_critical"
    assert status_for("Kubernetes") == "missing_critical"
    assert status_for("GraphQL") == "missing_nice_to_have"

    # Frequencies must not claim Microservices/AWS absent when CV has them.
    freq = {f.skill_name: f for f in result.skill_frequencies}
    assert freq["Microservices architecture"].cv_count > 0
    assert freq["Microservices architecture"].status == "matched"
    assert freq["Amazon Web Services (AWS)"].cv_count > 0
    assert freq["RESTful API development"].cv_count > 0

    # Summary must not still say AWS/microservices are missing.
    summary = result.summary_verdict.lower()
    assert "aws" in summary or "amazon" in summary
    assert "missing must-have" in summary
    assert "google cloud" in summary or "gcp" in summary
    assert "lacks microservices" not in summary


def test_git_does_not_overlap_gitlab_ci():
    """Canonical ids must keep Git ≠ GitLab CI/CD (frequency + coverage bug)."""
    from cv_analysis.analyzers.jd_match_enrichment import (
        _skill_lists_overlap,
        enrich_deterministic,
    )

    assert not _skill_lists_overlap("GitLab CI/CD", ["Git"])
    assert not _skill_lists_overlap("Git", ["GitLab CI/CD"])

    git = SkillEvidence(
        skill_name="Git",
        status="matched",
        evidence="GitHub Actions pipelines",
        source_section="experience",
        reasoning="",
        suggestion="",
    )
    result = _FakeResult([git])
    result.critical_gaps = []
    result.improvements = []
    result.summary_verdict = ""
    result.top_strengths = []
    result.skills_score = type("S", (), {"score": 50})()
    result.skill_frequencies = []
    result.format_check = None
    result.section_presence = None
    result.tone_analysis = None
    result.content_issues = []
    result.radar_scores = None

    cv = {
        "skills": ["Git", "GitHub"],
        "experience": ["Built CI/CD with GitHub Actions and Docker"],
        "summary": [],
        "projects": [],
    }
    jd_reqs = {
        "required_skills": ["Git", "GitLab CI/CD"],
        "nice_to_have_skills": [],
    }
    enrich_deterministic(result, cv, "Need Git and GitLab CI/CD", jd_reqs)

    by_name = {s.skill_name: s for s in result.skill_details}
    assert "GitLab CI/CD" in by_name
    assert by_name["GitLab CI/CD"].status.startswith("missing")
    freq = {f.skill_name: f for f in result.skill_frequencies}
    assert freq["GitLab CI/CD"].status == "missing"
    assert freq["GitLab CI/CD"].cv_count == 0
