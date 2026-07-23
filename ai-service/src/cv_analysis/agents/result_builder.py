"""Parse LLM output into typed dataclass models."""

from __future__ import annotations

import time
from datetime import datetime, timezone

from ..config import CVAnalysisConfig
from ..models import (
    AnalysisConfidenceResult,
    AnalysisResult,
    CompetencyProfile,
    CVCompletenessReport,
    DomainProficiency,
    EvidenceReference,
    HrRiskFlag,
    InterviewQuestion,
    JobMatchReport,
    MissingSkillsAnalysis,
    QuantifiableAchievementResult,
    SkillAssessment,
    SkillsAnalysisResult,
)
from ..rule_based import RuleBasedAnalyzers
from ..types import JDAnalysisResult
from ..hr_briefing import build_hr_briefing


class ResultBuilder:
    """Parse LLM output into typed dataclass models."""

    def __init__(self, config: CVAnalysisConfig) -> None:
        self._config = config

    # Valid evidence types per design spec
    _VALID_EVIDENCE_TYPES = frozenset({
        "matched_cv_section",
        "project_description",
        "experience_entry",
        "matched_keyword",
        "education_entry",
        "skill_listing",
    })

    def build(
        self,
        user_id: str,
        file_id: str,
        language: str,
        llm_result: dict,
        completeness_report: CVCompletenessReport,
        completeness_score: int,
        quantifiable_result: QuantifiableAchievementResult,
        employment_gaps: list,
        skills_analysis: SkillsAnalysisResult,
        confidence_result: AnalysisConfidenceResult,
        job_match_report: JobMatchReport | None,
        missing_skills_analysis: MissingSkillsAnalysis | None,
        start_time: float,
        interview_questions: list[InterviewQuestion] | None = None,
        experience_entries: list[str] | None = None,
        jd_analysis_result: JDAnalysisResult | None = None,
    ) -> AnalysisResult:
        """Build an AnalysisResult from rule-based + LLM results for a given language."""
        # Parse competency profile from LLM
        competency_profile = self.parse_competency_profile(llm_result)

        # Parse evidence from LLM
        evidence_support = self.parse_evidence_support(llm_result)

        # Override rule-based skill classification with LLM skill_verification
        skills_analysis = self.apply_llm_skill_overrides(skills_analysis, llm_result)

        # Sanitize: ensure items in unsupported actually have classification="unsupported"
        truly_unsupported = [
            a for a in skills_analysis.unsupported if a.classification == "unsupported"
        ]
        promoted = [
            a for a in skills_analysis.unsupported if a.classification != "unsupported"
        ]
        skills_analysis = SkillsAnalysisResult(
            well_evidenced=skills_analysis.well_evidenced + promoted,
            unsupported=truly_unsupported,
            implicit=skills_analysis.implicit,
            experience_duration=skills_analysis.experience_duration,
        )

        # Screening risks: CV-internal quality issues detected deterministically
        # (employment gaps). LLM-detected risks arrive directly on
        # ``hr_briefing.risk_flags`` and are merged in during enrichment.
        stage_risks = self.build_employment_gap_risks(employment_gaps)

        cv_years = (
            RuleBasedAnalyzers.estimate_total_experience_years(experience_entries)
            if experience_entries
            else None
        )
        jd_required_years = self._extract_jd_required_years(jd_analysis_result)

        hr_briefing = build_hr_briefing(
            skills_analysis=skills_analysis,
            competency_profile=competency_profile,
            evidence_support=evidence_support,
            interview_questions=interview_questions or [],
            job_match_report=job_match_report,
            missing_skills_analysis=missing_skills_analysis,
            llm_result=llm_result,
            stage_risks=stage_risks,
            cv_years=cv_years,
            jd_required_years=jd_required_years,
            missing_sections=completeness_report.missing_sections,
        )
        # Calculate duration
        duration_ms = int((time.time() - start_time) * 1000)
        timestamp = datetime.now(timezone.utc).isoformat()

        result = AnalysisResult(
            user_id=user_id,
            file_id=file_id,
            language=language,
            analysis_confidence=confidence_result.overall_confidence,
            cv_completeness=completeness_report,
            quantifiable_achievement=quantifiable_result,
            skills_analysis=skills_analysis,
            competency_profile=competency_profile,
            evidence_support=evidence_support,
            job_match_report=job_match_report,
            missing_skills_analysis=missing_skills_analysis,
            interview_questions=interview_questions or [],
            hr_briefing=hr_briefing,
            analysis_duration_ms=duration_ms,
            created_at=timestamp,
        )

        # Ensure every conclusion has evidence support
        result = self.ensure_evidence_completeness(result)

        return result

    @staticmethod
    def _extract_jd_required_years(jd_analysis_result: JDAnalysisResult | None) -> float | None:
        """Extract a required years-of-experience figure from JD analysis, if mentioned."""
        if jd_analysis_result is None:
            return None
        texts = [
            getattr(jd_analysis_result, "experience_level", "") or "",
            *(getattr(jd_analysis_result, "key_responsibilities", None) or []),
            *(getattr(jd_analysis_result, "competencies", None) or []),
        ]
        return RuleBasedAnalyzers.extract_years_mentioned(texts)

    def build_employment_gap_risks(self, employment_gaps: list) -> list[HrRiskFlag]:
        """Build CV-internal screening risk flags from rule-based employment gaps.

        These are deterministic quality/consistency issues on the CV itself —
        distinct from JD-relative weaknesses, which live under
        ``HrBriefing.jd_weaknesses``. LLM-detected risks are merged separately
        via ``hr_briefing.risk_flags`` during enrichment.
        """
        return [
            HrRiskFlag(
                code="employment_gap",
                severity="major",
                description=(
                    f"Employment gap of {gap.gap_months} months "
                    f"detected between {gap.gap_start} and {gap.gap_end}."
                ),
                evidence=f"Gap: {gap.gap_start} to {gap.gap_end}",
            )
            for gap in employment_gaps
        ][: self._config.max_weaknesses]

    def parse_competency_profile(self, llm_result: dict) -> CompetencyProfile:
        """Parse competency profile from LLM response."""
        profile_data = llm_result.get("competency_profile", {})

        if profile_data.get("insufficient_evidence", False):
            return CompetencyProfile(
                primary_domain=None,
                secondary_domains=[],
                insufficient_evidence=True,
            )

        primary_data = profile_data.get("primary_domain")
        primary_domain = self._parse_domain_proficiency(primary_data) if primary_data else None

        secondary_domains = [
            self._parse_domain_proficiency(d)
            for d in profile_data.get("secondary_domains", [])
            if d
        ]
        # Limit to 5 secondary domains
        secondary_domains = secondary_domains[:5]

        return CompetencyProfile(
            primary_domain=primary_domain,
            secondary_domains=secondary_domains,
            insufficient_evidence=primary_domain is None and not secondary_domains,
        )

    def _parse_domain_proficiency(self, data: dict) -> DomainProficiency:
        """Parse a single domain proficiency entry from LLM response."""
        evidence_items = [
            EvidenceReference(
                evidence_type=e.get("evidence_type", "experience_entry"),
                source_text=e.get("source_text", "")[:300],
                conclusion_reference=e.get("conclusion_reference", ""),
                evidence_status=e.get("evidence_status", "sufficient"),
            )
            for e in data.get("evidence", [])
        ]

        return DomainProficiency(
            domain=data.get("domain", "Backend"),
            proficiency_level=data.get("proficiency_level", "beginner"),
            confidence_score=max(0.0, min(1.0, data.get("confidence_score", 0.5))),
            evidence=evidence_items,
        )

    def parse_evidence_support(self, llm_result: dict) -> list[EvidenceReference]:
        """Parse evidence references from LLM response."""
        evidence_list: list[EvidenceReference] = []

        for e in llm_result.get("evidence_references", []):
            evidence_list.append(
                EvidenceReference(
                    evidence_type=e.get("evidence_type", "matched_cv_section"),
                    source_text=e.get("source_text", "")[:300],
                    conclusion_reference=e.get("conclusion_reference", ""),
                    evidence_status=e.get("evidence_status", "sufficient"),
                )
            )

        return evidence_list

    def apply_llm_skill_overrides(
        self, skills_analysis: SkillsAnalysisResult, llm_result: dict
    ) -> SkillsAnalysisResult:
        """Merge LLM skill_verification with rule-based classification.

        Strategy: LLM overrides ONLY for skills it explicitly verifies.
        Skills NOT mentioned by LLM keep their rule-based classification.
        """
        skill_verification = llm_result.get("skill_verification", [])
        if not skill_verification:
            return skills_analysis  # No LLM data, keep rule-based

        # Build LLM lookup: skill_name (lower) → verdict
        llm_verdicts: dict[str, dict] = {}
        for item in skill_verification:
            skill_name = item.get("skill", "").strip()
            if skill_name:
                llm_verdicts[skill_name.lower()] = item

        # Start with rule-based results, then override with LLM verdicts
        well_evidenced: list[SkillAssessment] = []
        unsupported: list[SkillAssessment] = []

        # Process rule-based well_evidenced: keep unless LLM says unsupported
        for assessment in skills_analysis.well_evidenced:
            llm_item = llm_verdicts.get(assessment.skill_name.lower())
            if llm_item and llm_item.get("status", "").lower() == "unsupported":
                # LLM disagrees — demote to unsupported
                unsupported.append(assessment)
            else:
                well_evidenced.append(assessment)

        # Process rule-based unsupported: promote if LLM says evidenced/contextual
        for assessment in skills_analysis.unsupported:
            llm_item = llm_verdicts.get(assessment.skill_name.lower())
            if llm_item and llm_item.get("status", "").lower() in ("evidenced", "contextual"):
                # LLM says it IS evidenced — promote
                evidence_quote = llm_item.get("evidence_quote", "")
                reasoning = llm_item.get("reasoning", "")
                evidence = [EvidenceReference(
                    evidence_type="experience_entry" if evidence_quote else "skill_listing",
                    source_text=evidence_quote[:300] if evidence_quote else assessment.skill_name,
                    conclusion_reference=reasoning or "Verified by semantic analysis",
                    evidence_status="sufficient",
                )]
                well_evidenced.append(SkillAssessment(
                    skill_name=assessment.skill_name,
                    classification="well-evidenced",
                    evidence=evidence,
                ))
            else:
                # LLM either agrees (unsupported) or didn't mention it — keep as-is
                unsupported.append(assessment)

        # Add any NEW skills from LLM that weren't in rule-based at all
        existing_names = {a.skill_name.lower() for a in well_evidenced + unsupported + skills_analysis.implicit}
        for skill_lower, item in llm_verdicts.items():
            if skill_lower not in existing_names:
                skill_name = item.get("skill", "")
                status = item.get("status", "").lower()
                evidence_quote = item.get("evidence_quote", "")
                reasoning = item.get("reasoning", "")
                evidence = [EvidenceReference(
                    evidence_type="experience_entry" if evidence_quote else "skill_listing",
                    source_text=evidence_quote[:300] if evidence_quote else skill_name,
                    conclusion_reference=reasoning or f"LLM: {skill_name} is {status}",
                    evidence_status="sufficient" if status in ("evidenced", "contextual") else "insufficient_evidence",
                )]
                if status in ("evidenced", "contextual"):
                    well_evidenced.append(SkillAssessment(skill_name=skill_name, classification="well-evidenced", evidence=evidence))
                elif status == "unsupported":
                    unsupported.append(SkillAssessment(skill_name=skill_name, classification="unsupported", evidence=evidence))

        return SkillsAnalysisResult(
            well_evidenced=well_evidenced,
            unsupported=unsupported,
            implicit=skills_analysis.implicit,
            experience_duration=skills_analysis.experience_duration,
        )

    def _validate_evidence_reference(self, ref: EvidenceReference) -> EvidenceReference:
        """Validate and normalize a single EvidenceReference."""
        # Validate evidence_type, default to "matched_cv_section" if invalid
        if ref.evidence_type not in self._VALID_EVIDENCE_TYPES:
            ref.evidence_type = "matched_cv_section"

        # Truncate source_text to 300 characters
        if len(ref.source_text) > 300:
            ref.source_text = ref.source_text[:300]

        return ref

    def ensure_evidence_completeness(self, result: AnalysisResult) -> AnalysisResult:
        """Ensure every major conclusion has at least one EvidenceReference.

        Validates all evidence references, checks skill assessments,
        competency profile, and missing requirements for evidence completeness.
        Collects all evidence into the evidence_support list.
        """
        all_evidence: list[EvidenceReference] = []

        # --- 1. Validate existing evidence_support entries ---
        for ref in result.evidence_support:
            self._validate_evidence_reference(ref)
        all_evidence.extend(result.evidence_support)

        # --- 2. Check skill assessments ---
        for assessment in result.skills_analysis.well_evidenced:
            # Validate existing evidence
            for ref in assessment.evidence:
                self._validate_evidence_reference(ref)
            # well-evidenced skills should have ≥ 1 evidence (already set by rule-based)
            if not assessment.evidence:
                ref = EvidenceReference(
                    evidence_type="skill_listing",
                    source_text=assessment.skill_name,
                    conclusion_reference=f"Skill '{assessment.skill_name}' classified as well-evidenced",
                    evidence_status="insufficient_evidence",
                )
                assessment.evidence.append(ref)
            all_evidence.extend(assessment.evidence)

        for assessment in result.skills_analysis.unsupported:
            for ref in assessment.evidence:
                self._validate_evidence_reference(ref)
            # unsupported skills need evidence with status "insufficient_evidence"
            has_insufficient = any(
                ref.evidence_status == "insufficient_evidence"
                for ref in assessment.evidence
            )
            if not assessment.evidence or not has_insufficient:
                ref = EvidenceReference(
                    evidence_type="skill_listing",
                    source_text=assessment.skill_name,
                    conclusion_reference=f"Skill '{assessment.skill_name}' listed but not evidenced in experience/projects",
                    evidence_status="insufficient_evidence",
                )
                assessment.evidence.append(ref)
            all_evidence.extend(assessment.evidence)

        for assessment in result.skills_analysis.implicit:
            for ref in assessment.evidence:
                self._validate_evidence_reference(ref)
            if not assessment.evidence:
                ref = EvidenceReference(
                    evidence_type="experience_entry",
                    source_text=assessment.skill_name,
                    conclusion_reference=f"Skill '{assessment.skill_name}' implied from experience/projects",
                    evidence_status="sufficient",
                )
                assessment.evidence.append(ref)
            all_evidence.extend(assessment.evidence)

        # --- 3. Check competency profile ---
        if result.competency_profile.primary_domain is not None:
            domain = result.competency_profile.primary_domain
            for ref in domain.evidence:
                self._validate_evidence_reference(ref)
            if not domain.evidence:
                domain.confidence_score = min(domain.confidence_score, 0.49)
                ref = EvidenceReference(
                    evidence_type="matched_cv_section",
                    source_text=f"Domain: {domain.domain}",
                    conclusion_reference=f"Proficiency level '{domain.proficiency_level}' for {domain.domain}",
                    evidence_status="insufficient_evidence",
                )
                domain.evidence.append(ref)
            all_evidence.extend(domain.evidence)

        for domain in result.competency_profile.secondary_domains:
            for ref in domain.evidence:
                self._validate_evidence_reference(ref)
            if not domain.evidence:
                domain.confidence_score = min(domain.confidence_score, 0.49)
                ref = EvidenceReference(
                    evidence_type="matched_cv_section",
                    source_text=f"Domain: {domain.domain}",
                    conclusion_reference=f"Proficiency level '{domain.proficiency_level}' for {domain.domain}",
                    evidence_status="insufficient_evidence",
                )
                domain.evidence.append(ref)
            all_evidence.extend(domain.evidence)

        # --- 4. Check missing requirements (if job_match_report exists) ---
        if result.job_match_report is not None:
            for req in result.job_match_report.missing_requirements:
                ref = EvidenceReference(
                    evidence_type="matched_cv_section",
                    source_text=f"Requirement: {req.requirement[:280]}",
                    conclusion_reference=f"Sought '{req.evidence_sought}' but not found in CV",
                    evidence_status="insufficient_evidence",
                )
                all_evidence.append(ref)

        # --- 5. Collect all evidence into evidence_support ---
        result.evidence_support = all_evidence

        return result
