"""Output Assembler — builds final AnalysisResult from Stage outputs."""

from __future__ import annotations

import re
import time


_ENTRY_TO_SECTION_MAP = {
    "experience": "experience",
    "project": "projects",
    "education": "education",
    "summary": "summary",
    "skill": "skills",
    "achievement": "achievements",
    "volunteer": "volunteer",
    "publication": "publications",
}


def _entry_targets_absent_section(entry_id: str, absent_sections: set[str]) -> bool:
    """Check if an entry_id (e.g. 'experience_01') refers to a section that's absent."""
    entry_lower = entry_id.lower()
    for prefix, section in _ENTRY_TO_SECTION_MAP.items():
        if entry_lower.startswith(prefix) and section in absent_sections:
            return True
    return False


def _truncate_at_word_boundary(text: str, max_length: int) -> str:
    """Truncate text at word boundary without cutting mid-word."""
    if len(text) <= max_length:
        return text
    truncated = text[:max_length].rsplit(' ', 1)[0]
    if not truncated:  # Single word longer than max_length
        return text[:max_length] + "..."
    return truncated + "..."


def _sanitize_hallucinated_metrics(text: str) -> str:
    """Replace concrete fabricated metrics and strip fake examples from suggestions.

    LLMs tend to hallucinate specific numbers (500 pods, 80%, $2M) and
    fake examples ("e.g., 'Achieved 90% on TOEIC'") in recommendations.
    Replace/strip them so the user only sees structural guidance.
    """

    # Strip "e.g., '...'" patterns entirely — LLM invented examples
    text = re.sub(r",?\s*e\.g\.[\s,]*['\"].*?['\"]", "", text, flags=re.IGNORECASE)
    # Also strip "e.g., ..." to end of sentence (no quotes)
    text = re.sub(r",?\s*e\.g\.\s+[^.]{10,}(?:\.|$)", ".", text, flags=re.IGNORECASE)
    # Strip "for example, '...'" patterns
    text = re.sub(r",?\s*for example[\s,]*['\"].*?['\"]", "", text, flags=re.IGNORECASE)

    # Replace patterns like "500 pods" → "[number] pods"
    text = re.sub(
        r'\b\d{2,}\+?\s+(pods?|containers?|nodes?|servers?|instances?|'
        r'microservices?|users?|requests?|services?|engineers?|'
        r'team members?|endpoints?|APIs?|clusters?|modules?)\b',
        r'[number] \1',
        text, flags=re.IGNORECASE,
    )

    # Replace "by 80%" or "by 30%" → "by [percentage]"
    text = re.sub(r'\bby\s+\d+(\.\d+)?%', 'by [percentage]', text, flags=re.IGNORECASE)

    # Replace standalone percentages in context
    text = re.sub(
        r'(?:reducing|improving|increasing|automating|achieving|saving)\s+.*?\d+(\.\d+)?%',
        lambda m: re.sub(r'\d+(\.\d+)?%', '[percentage]', m.group()),
        text, flags=re.IGNORECASE,
    )

    # Replace "Achieved X% on Y" or "scored X on Y" patterns (TOEIC, IELTS etc)
    text = re.sub(r'\b(?:achieved|scored|obtained|got)\s+\d+%?\s+(?:on|in|for)\b', 'Add your actual score for', text, flags=re.IGNORECASE)

    # Replace dollar amounts
    text = re.sub(r'\$\d[\d,.]*[KMBkmb]?\b', '[$amount]', text)

    # Replace "10x" multipliers
    text = re.sub(r'\b\d+(\.\d+)?x\b', '[multiplier]x', text, flags=re.IGNORECASE)

    # Clean up double spaces and trailing punctuation
    text = re.sub(r'\s{2,}', ' ', text).strip()
    text = re.sub(r'\s+\.', '.', text)

    return text

from ..models import (
    AnalysisResult,
    AnalysisConfidenceResult,
    ATSCompatibilityResult,
    CVCompletenessReport,
    CompetencyProfile,
    DomainProficiency,
    EvidenceReference,
    ImprovementSuggestion,
    LayoutEvaluation,
    QuantifiableAchievementResult,
    ScoringComponent,
    SkillAssessment,
    SkillsAnalysisResult,
    WeaknessItem as LegacyWeaknessItem,
    ATSWeights,
)
from ..analyzers.models import (
    WeaknessItem, SkillsResult, ATSResult,
    SummaryResult, SectionAnalysis,
)
from ..preprocessing.models import PreprocessedCV


def assemble_final_result(
    user_id: str,
    file_id: str,
    language: str,
    preprocessed: PreprocessedCV,
    summary_result: SummaryResult,
    experience_results: list[SectionAnalysis],
    project_results: list[SectionAnalysis],
    skills_result: SkillsResult,
    ats_result: ATSResult,
    weaknesses: list[WeaknessItem],
    start_time: float,
) -> AnalysisResult:
    """Assemble final AnalysisResult matching the legacy JSON schema.

    Maps new Stage 2 outputs back to the existing frontend contract.
    """
    # === Skills Analysis ===
    well_evidenced = [
        SkillAssessment(
            skill_name=s.skill_name,
            classification="well-evidenced",
            evidence=[EvidenceReference(
                evidence_type="experience_entry",
                source_text=s.evidence_text[:300] if s.evidence_text else s.skill_name,
                conclusion_reference=s.reasoning or f"Skill '{s.skill_name}' is well-evidenced",
                evidence_status="sufficient",
            )],
        )
        for s in skills_result.well_evidenced
    ]

    unsupported = [
        SkillAssessment(
            skill_name=s.skill_name,
            classification="unsupported",
            evidence=[EvidenceReference(
                evidence_type="skill_listing",
                source_text=s.skill_name,
                conclusion_reference=f"Skill '{s.skill_name}' has no supporting evidence",
                evidence_status="insufficient_evidence",
            )],
        )
        for s in skills_result.unsupported
    ]

    skills_analysis = SkillsAnalysisResult(
        well_evidenced=well_evidenced,
        unsupported=unsupported,
        implicit=skills_result.implicit if hasattr(skills_result, 'implicit') else [],
        experience_duration=None,
    )

    # === Weakness Report (convert to legacy format) ===
    # Final phantom company guardrail — filter at assembly level
    _phantom_kw = ("no company", "unknown company", "at unknown", "(no company")
    filtered_weaknesses = [
        w for w in weaknesses
        if not any(kw in w.original_text.lower() + " " + w.suggestion.lower() for kw in _phantom_kw)
    ]

    # Bug fix: If CV has NO experience sections (project-based/student CV),
    # force-drop ALL weaknesses targeting "experience" — LLM may hallucinate
    # entries like "DevOps Engineer at unknown company" from the title line.
    # UNIVERSAL: drop weaknesses for ANY absent section.
    absent = preprocessed.section_presence.absent_sections
    if absent:
        filtered_weaknesses = [
            w for w in filtered_weaknesses
            if not _entry_targets_absent_section(w.entry_id, absent)
        ]
    weakness_report = [
        LegacyWeaknessItem(
            weakness_type=w.code.value.lower(),
            severity=w.severity,
            description=_sanitize_hallucinated_metrics(w.suggestion),
            affected_section=w.entry_id.split("_")[0] if "_" in w.entry_id else w.entry_id,
            evidence=EvidenceReference(
                evidence_type="matched_cv_section",
                source_text=_truncate_at_word_boundary(w.original_text, 300),
                conclusion_reference=_sanitize_hallucinated_metrics(
                    _truncate_at_word_boundary(w.suggestion, 200)
                ),
                evidence_status="sufficient",
            ),
        )
        for w in filtered_weaknesses
    ]

    # === ATS Compatibility ===
    overall_ats = round(
        ats_result.structure_score * 0.3
        + ats_result.readability_score * 0.25
        + 100 * 0.25  # completeness (all sections present)
        + ats_result.keyword_coverage_score * 0.2
    )

    ats_compatibility = ATSCompatibilityResult(
        overall_score=overall_ats,
        structure_score=ats_result.structure_score,
        readability_score=ats_result.readability_score,
        completeness_score=100,
        keyword_coverage_score=ats_result.keyword_coverage_score,
        scoring_breakdown=[
            ScoringComponent(factor="structure", score=ats_result.structure_score, weight=0.3, weighted_contribution=round(ats_result.structure_score * 0.3, 1)),
            ScoringComponent(factor="readability", score=ats_result.readability_score, weight=0.25, weighted_contribution=round(ats_result.readability_score * 0.25, 1)),
            ScoringComponent(factor="completeness", score=100, weight=0.25, weighted_contribution=25.0),
            ScoringComponent(factor="keyword_coverage", score=ats_result.keyword_coverage_score, weight=0.2, weighted_contribution=round(ats_result.keyword_coverage_score * 0.2, 1)),
        ],
        weights=ATSWeights(),
    )

    # === Layout Evaluation ===
    layout_evaluation = LayoutEvaluation(
        quality_rating=summary_result.quality_rating,
        section_ordering_assessment="CV follows standard structure with clear section headers.",
        content_density_assessment=ats_result.commentary or "Content density is appropriate.",
        whitespace_balance_assessment="Whitespace usage is adequate for readability.",
        information_hierarchy_assessment="Important information is prominently displayed.",
        commentary=ats_result.commentary or "Overall CV structure is acceptable.",
        missing_sections=[],
    )

    # === Competency Profile ===
    competency_profile = CompetencyProfile(
        primary_domain=DomainProficiency(
            domain=preprocessed.target_role.split()[0] if preprocessed.target_role else "Backend",
            proficiency_level="intermediate",
            confidence_score=0.7,
            evidence=[],
        ),
        secondary_domains=[],
        insufficient_evidence=False,
    )

    # === Evidence Support ===
    evidence_support = []
    for sa in experience_results + project_results:
        for strength in sa.strengths[:2]:
            evidence_support.append(EvidenceReference(
                evidence_type="experience_entry" if "experience" in sa.entry_id else "project_description",
                source_text=_truncate_at_word_boundary(strength, 300),
                conclusion_reference=f"Demonstrates proficiency in {sa.entry_id}",
                evidence_status="sufficient",
            ))

    # === Improvement Suggestions ===
    suggestions = []
    for w in weaknesses[:8]:
        # Skip suggestions targeting sections that don't exist in this CV
        if absent and _entry_targets_absent_section(w.entry_id, absent):
            continue

        issue_text = _truncate_at_word_boundary(w.original_text, 150)
        suggestion_text = _sanitize_hallucinated_metrics(
            _truncate_at_word_boundary(w.suggestion, 250)
        )

        suggestions.append(ImprovementSuggestion(
            section_reference=w.entry_id.split("_")[0].capitalize() if "_" in w.entry_id else w.entry_id.capitalize(),
            issue=issue_text,
            recommendation=suggestion_text,
            priority=1 if w.severity == "major" else 2,
            related_weakness_type=w.code.value.lower(),
        ))

    # === Completeness ===
    completeness = CVCompletenessReport(
        contact_info=bool(preprocessed.contact_info),
        summary=bool(preprocessed.summary),
        skills=bool(preprocessed.skills),
        experience=bool(preprocessed.experience_sections),
        education=bool(preprocessed.education),
        projects=bool(preprocessed.project_sections),
        missing_sections=[],
        completeness_status="complete",
    )

    # === Quantifiable ===
    quantifiable = QuantifiableAchievementResult(
        total_entries=preprocessed.quantifiable_total,
        entries_with_quantifiable=preprocessed.quantifiable_count,
        quantifiable_coverage_ratio=preprocessed.quantifiable_ratio,
        flagged_entries=[],
    )

    # === Confidence ===
    total_skills = len(well_evidenced) + len(unsupported)
    confidence_score = len(well_evidenced) / max(total_skills, 1) * 0.8 + 0.1

    elapsed_ms = int((time.time() - start_time) * 1000)

    return AnalysisResult(
        user_id=user_id,
        file_id=file_id,
        language=language,
        cv_completeness=completeness,
        skills_analysis=skills_analysis,
        weakness_report=weakness_report,
        improvement_suggestions=suggestions,
        ats_compatibility=ats_compatibility,
        layout_evaluation=layout_evaluation,
        competency_profile=competency_profile,
        evidence_support=evidence_support,
        analysis_confidence=confidence_score,
        analysis_duration_ms=elapsed_ms,
        interview_questions=[],  # Kept separate, not refactored
        job_match_report=None,
        missing_skills_analysis=None,
        quantifiable_achievement=quantifiable,
    )
