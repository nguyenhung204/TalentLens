"""Parse LLM output into typed dataclass models."""

from __future__ import annotations

import time
from datetime import datetime, timezone

from ..config import CVAnalysisConfig
from ..models import (
    AnalysisConfidenceResult,
    AnalysisResult,
    ATSCompatibilityResult,
    ATSWeights,
    CompetencyProfile,
    CVCompletenessReport,
    DomainProficiency,
    EvidenceReference,
    ImprovementSuggestion,
    InterviewQuestion,
    JobMatchReport,
    LayoutEvaluation,
    MissingSkillsAnalysis,
    QuantifiableAchievementResult,
    ScoringComponent,
    SkillAssessment,
    SkillsAnalysisResult,
    WeaknessItem,
)
from ..rule_based import RuleBasedAnalyzers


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
    ) -> AnalysisResult:
        """Build an AnalysisResult from rule-based + LLM results for a given language."""
        # Extract LLM sub-scores
        structure_score = llm_result.get("ats_sub_scores", {}).get("structure", 0)
        readability_score = llm_result.get("ats_sub_scores", {}).get("readability", 0)
        keyword_coverage_score = llm_result.get("ats_sub_scores", {}).get(
            "keyword_coverage", 0
        )

        # Compute ATS score using rule-based calculator
        weights = ATSWeights(
            structure=self._config.ats_structure_weight,
            readability=self._config.ats_readability_weight,
            completeness=self._config.ats_completeness_weight,
            keyword_coverage=self._config.ats_keyword_coverage_weight,
        )

        overall_ats = RuleBasedAnalyzers.compute_ats_score(
            structure_score=structure_score,
            readability_score=readability_score,
            completeness_score=completeness_score,
            keyword_coverage_score=keyword_coverage_score,
            weights=weights,
        )

        scoring_breakdown = [
            ScoringComponent(
                factor="structure",
                score=structure_score,
                weight=weights.structure,
                weighted_contribution=round(weights.structure * structure_score, 2),
            ),
            ScoringComponent(
                factor="readability",
                score=readability_score,
                weight=weights.readability,
                weighted_contribution=round(weights.readability * readability_score, 2),
            ),
            ScoringComponent(
                factor="completeness",
                score=completeness_score,
                weight=weights.completeness,
                weighted_contribution=round(weights.completeness * completeness_score, 2),
            ),
            ScoringComponent(
                factor="keyword_coverage",
                score=keyword_coverage_score,
                weight=weights.keyword_coverage,
                weighted_contribution=round(
                    weights.keyword_coverage * keyword_coverage_score, 2
                ),
            ),
        ]

        ats_compatibility = ATSCompatibilityResult(
            overall_score=overall_ats,
            structure_score=structure_score,
            readability_score=readability_score,
            completeness_score=completeness_score,
            keyword_coverage_score=keyword_coverage_score,
            weights=weights,
            scoring_breakdown=scoring_breakdown,
        )

        # Parse layout evaluation from LLM
        layout_evaluation = self.parse_layout_evaluation(
            llm_result, completeness_report.missing_sections
        )

        # Parse weaknesses from LLM
        weakness_report = self.parse_weakness_report(llm_result, employment_gaps)

        # Parse improvement suggestions from LLM (finalization happens after job match)
        llm_suggestions = self.parse_improvement_suggestions(llm_result)

        # Parse competency profile from LLM
        competency_profile = self.parse_competency_profile(llm_result)

        # Parse evidence from LLM
        evidence_support = self.parse_evidence_support(llm_result)

        # Override rule-based skill classification with LLM skill_verification
        skills_analysis = self.apply_llm_skill_overrides(skills_analysis, llm_result)

        # Sanitize: ensure items in unsupported actually have classification="unsupported"
        # LLM override may change classification without moving item between arrays
        truly_unsupported = [a for a in skills_analysis.unsupported if a.classification == "unsupported"]
        promoted = [a for a in skills_analysis.unsupported if a.classification != "unsupported"]
        skills_analysis = SkillsAnalysisResult(
            well_evidenced=skills_analysis.well_evidenced + promoted,
            unsupported=truly_unsupported,
            implicit=skills_analysis.implicit,
            experience_duration=skills_analysis.experience_duration,
        )

        # Finalize suggestions with all scores available
        job_match_score = job_match_report.overall_job_match_score if job_match_report else None
        improvement_suggestions = self.finalize_suggestions(
            llm_suggestions,
            ats_score=overall_ats,
            job_match_score=job_match_score,
            quantifiable_ratio=quantifiable_result.quantifiable_coverage_ratio,
        )

        # Calculate duration
        duration_ms = int((time.time() - start_time) * 1000)
        timestamp = datetime.now(timezone.utc).isoformat()

        result = AnalysisResult(
            user_id=user_id,
            file_id=file_id,
            language=language,
            analysis_confidence=confidence_result.overall_confidence,
            ats_compatibility=ats_compatibility,
            layout_evaluation=layout_evaluation,
            weakness_report=weakness_report,
            improvement_suggestions=improvement_suggestions,
            cv_completeness=completeness_report,
            quantifiable_achievement=quantifiable_result,
            skills_analysis=skills_analysis,
            competency_profile=competency_profile,
            evidence_support=evidence_support,
            job_match_report=job_match_report,
            missing_skills_analysis=missing_skills_analysis,
            interview_questions=interview_questions or [],
            analysis_duration_ms=duration_ms,
            created_at=timestamp,
        )

        # Ensure every conclusion has evidence support
        result = self.ensure_evidence_completeness(result)

        return result

    def parse_layout_evaluation(
        self, llm_result: dict, missing_sections: list[str]
    ) -> LayoutEvaluation:
        """Parse layout evaluation from LLM response."""
        layout = llm_result.get("layout_evaluation", {})
        return LayoutEvaluation(
            quality_rating=layout.get("quality_rating", "poor"),
            section_ordering_assessment=layout.get(
                "section_ordering_assessment", ""
            ),
            content_density_assessment=layout.get(
                "content_density_assessment", ""
            ),
            whitespace_balance_assessment=layout.get(
                "whitespace_balance_assessment", ""
            ),
            information_hierarchy_assessment=layout.get(
                "information_hierarchy_assessment", ""
            ),
            missing_sections=missing_sections,
            commentary=layout.get("commentary", ""),
        )

    def parse_weakness_report(
        self, llm_result: dict, employment_gaps: list
    ) -> list[WeaknessItem]:
        """Parse weakness report from LLM response, merging with rule-based gap detection."""
        weaknesses: list[WeaknessItem] = []

        # Add employment gap weaknesses from rule-based detection
        for gap in employment_gaps:
            weaknesses.append(
                WeaknessItem(
                    weakness_type="employment_gap",
                    severity="major",
                    description=(
                        f"Employment gap of {gap.gap_months} months "
                        f"detected between {gap.gap_start} and {gap.gap_end}."
                    ),
                    affected_section="Experience",
                    evidence=EvidenceReference(
                        evidence_type="experience_entry",
                        source_text=f"Gap: {gap.gap_start} to {gap.gap_end}",
                        conclusion_reference="Employment gap detected via date analysis",
                        evidence_status="sufficient",
                    ),
                )
            )

        # Add LLM-detected weaknesses (with validation)
        for w in llm_result.get("weaknesses", []):
            evidence_data = w.get("evidence", {})
            source_text = evidence_data.get("source_text", "")[:300]
            weakness_type = w.get("weakness_type", "vague_description")
            affected_section = w.get("affected_section", "")

            # Validate: "inconsistent_dates" must cite text with actual dates
            if "date" in weakness_type.lower() or "inconsistent_date" in weakness_type:
                import re
                date_pattern = re.compile(r'\d{1,2}/\d{4}|\d{4}\s*[-–]\s*\d{4}|\d{2}/\d{2}/\d{4}')
                if not date_pattern.search(source_text):
                    continue  # Skip — evidence doesn't contain actual dates

            # Validate: weakness about skills shouldn't cite summary/contact sections
            if weakness_type == "missing_context" and affected_section.lower() in ("summary", "contact"):
                continue

            evidence = EvidenceReference(
                evidence_type=evidence_data.get("evidence_type", "matched_cv_section"),
                source_text=source_text,
                conclusion_reference=evidence_data.get("conclusion_reference", ""),
                evidence_status=evidence_data.get("evidence_status", "sufficient"),
            )
            weaknesses.append(
                WeaknessItem(
                    weakness_type=weakness_type,
                    severity=w.get("severity", "minor"),
                    description=w.get("description", ""),
                    affected_section=affected_section,
                    evidence=evidence,
                )
            )

        # Enforce max weaknesses limit
        weaknesses = weaknesses[: self._config.max_weaknesses]

        # Sort by severity if more than 10 items
        if len(weaknesses) > 10:
            severity_order = {"critical": 0, "major": 1, "minor": 2}
            weaknesses.sort(key=lambda w: severity_order.get(w.severity, 3))

        return weaknesses

    def parse_improvement_suggestions(
        self, llm_result: dict
    ) -> list[ImprovementSuggestion]:
        """Parse improvement suggestions from LLM response."""
        suggestions: list[ImprovementSuggestion] = []

        for s in llm_result.get("improvement_suggestions", []):
            recommendation = s.get("recommendation", "")[:200]
            suggestions.append(
                ImprovementSuggestion(
                    section_reference=s.get("section_reference", "General"),
                    issue=s.get("issue", ""),
                    recommendation=recommendation,
                    priority=s.get("priority", len(suggestions) + 1),
                    related_weakness_type=s.get("related_weakness_type"),
                )
            )

        return suggestions

    def finalize_suggestions(
        self,
        llm_suggestions: list[ImprovementSuggestion],
        ats_score: int,
        job_match_score: int | None,
        quantifiable_ratio: int,
    ) -> list[ImprovementSuggestion]:
        """Post-process suggestions: deduplicate, add conditional, enforce bounds and ordering."""
        # 1. Remove duplicates by (section_reference, issue) combination
        seen: set[tuple[str, str]] = set()
        unique_suggestions: list[ImprovementSuggestion] = []
        for s in llm_suggestions:
            key = (s.section_reference, s.issue)
            if key not in seen:
                seen.add(key)
                unique_suggestions.append(s)

        # 2. Add conditional suggestions based on scores
        if ats_score < self._config.low_ats_threshold:
            has_ats = any(
                (s.related_weakness_type and "ats" in s.related_weakness_type.lower())
                or (s.section_reference == "General" and "ats" in s.issue.lower())
                for s in unique_suggestions
            )
            if not has_ats:
                unique_suggestions.append(
                    ImprovementSuggestion(
                        section_reference="General",
                        issue="Low ATS compatibility score detected",
                        recommendation="Use standard section headers, avoid tables/graphics, and include role-relevant keywords to improve ATS parsing.",
                        priority=1,
                        related_weakness_type="ats_compatibility",
                    )
                )

        if job_match_score is not None and job_match_score < self._config.low_job_match_threshold:
            has_job_match = any(
                "job" in s.issue.lower() or "match" in s.issue.lower()
                or (s.related_weakness_type and "job" in s.related_weakness_type.lower())
                for s in unique_suggestions
            )
            if not has_job_match:
                unique_suggestions.append(
                    ImprovementSuggestion(
                        section_reference="Skills",
                        issue="Low job match score - missing skills from job description",
                        recommendation="Incorporate missing skills from the job description into your skills and experience sections.",
                        priority=2,
                        related_weakness_type="job_match",
                    )
                )

        if quantifiable_ratio < self._config.low_quantifiable_coverage_threshold:
            has_quantifiable = any(
                "quantif" in s.issue.lower() or "metric" in s.issue.lower()
                or "measur" in s.issue.lower()
                for s in unique_suggestions
            )
            if not has_quantifiable:
                unique_suggestions.append(
                    ImprovementSuggestion(
                        section_reference="Experience",
                        issue="Low quantifiable achievement coverage",
                        recommendation="Add measurable achievements with specific numbers, percentages, or metrics to experience entries.",
                        priority=2,
                        related_weakness_type="vague_description",
                    )
                )

        # 3. Ensure minimum of 3 suggestions with best-practice fallbacks
        best_practice_suggestions = [
            ImprovementSuggestion(
                section_reference="Experience",
                issue="Experience entries could benefit from quantified results",
                recommendation="Quantify achievements with specific numbers and metrics.",
                priority=3,
                related_weakness_type=None,
            ),
            ImprovementSuggestion(
                section_reference="Experience",
                issue="Experience descriptions lack strong action verbs",
                recommendation="Add action verbs to experience descriptions.",
                priority=4,
                related_weakness_type=None,
            ),
            ImprovementSuggestion(
                section_reference="Skills",
                issue="Skills lack supporting evidence in experience or projects",
                recommendation="Ensure each skill is evidenced in experience or projects.",
                priority=5,
                related_weakness_type=None,
            ),
        ]

        bp_index = 0
        while len(unique_suggestions) < self._config.min_suggestions and bp_index < len(best_practice_suggestions):
            candidate = best_practice_suggestions[bp_index]
            key = (candidate.section_reference, candidate.issue)
            if key not in seen:
                seen.add(key)
                unique_suggestions.append(candidate)
            bp_index += 1

        # 4. Enforce 200 character limit on recommendation
        for s in unique_suggestions:
            if len(s.recommendation) > 200:
                s.recommendation = s.recommendation[:200]

        # 5. Sort by priority (1 = highest)
        unique_suggestions.sort(key=lambda s: s.priority)

        # 6. Truncate to max_suggestions
        unique_suggestions = unique_suggestions[: self._config.max_suggestions]

        return unique_suggestions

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

        Validates all evidence references, checks skill assessments, weaknesses,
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

        # --- 3. Check weaknesses ---
        for weakness in result.weakness_report:
            self._validate_evidence_reference(weakness.evidence)
            if not weakness.evidence.source_text:
                weakness.evidence.evidence_status = "insufficient_evidence"
            all_evidence.append(weakness.evidence)

        # --- 4. Check competency profile ---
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

        # --- 5. Check missing requirements (if job_match_report exists) ---
        if result.job_match_report is not None:
            for req in result.job_match_report.missing_requirements:
                ref = EvidenceReference(
                    evidence_type="matched_cv_section",
                    source_text=f"Requirement: {req.requirement[:280]}",
                    conclusion_reference=f"Sought '{req.evidence_sought}' but not found in CV",
                    evidence_status="insufficient_evidence",
                )
                all_evidence.append(ref)

        # --- 6. Collect all evidence into evidence_support ---
        result.evidence_support = all_evidence

        return result
