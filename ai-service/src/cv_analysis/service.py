"""CVAnalysisService - Thin orchestrator for LLM-powered CV analysis."""

from __future__ import annotations

import logging
import time

from .repository import AnalysisRepository
from .config import CVAnalysisConfig
from .models import (
    AnalysisResult,
    InterviewQuestion,
    SkillsAnalysisResult,
)
from .types import JDAnalysisResult
from .groq_client import GroqLLMClient
from .rule_based import RuleBasedAnalyzers
from .agents.context_matcher import ContextMatcher
from .agents.technical_reviewer import TechnicalReviewer
from .agents.result_builder import ResultBuilder
from .agents.validator import ResultValidator
from .job_match import JobMatchAnalyzer
from .skill_graph import SkillNormalizer

logger = logging.getLogger(__name__)


class CVAnalysisService:
    """Orchestrates LLM-powered CV analysis producing structured feedback."""

    def __init__(
        self,
        groq_client: GroqLLMClient,
        analysis_repository: AnalysisRepository,
        config: CVAnalysisConfig,
    ) -> None:
        self._groq_client = groq_client
        self._analysis_repository = analysis_repository
        self._config = config
        self._last_failure_reason: str | None = None

        # Agents
        self._skill_normalizer = SkillNormalizer()
        self._context_matcher = ContextMatcher(groq_client, self._skill_normalizer)
        self._technical_reviewer = TechnicalReviewer(groq_client, config)
        self._result_builder = ResultBuilder(config)
        self._validator = ResultValidator()
        self._job_match_analyzer = JobMatchAnalyzer(config)

    @staticmethod
    def validate_cv_processed_payload(payload: dict) -> tuple[bool, str | None]:
        """Validate a cv.processed event payload for required fields.

        Returns (True, None) if valid, or (False, error_message) if invalid.
        Invalid events should be discarded with error logging (no failure event).
        """
        if not isinstance(payload, dict):
            return False, "Payload is not a dictionary"

        user_id = payload.get("userId")
        if not user_id or not isinstance(user_id, str) or not user_id.strip():
            return False, "Missing or empty userId"

        file_id = payload.get("fileId")
        if not file_id or not isinstance(file_id, str) or not file_id.strip():
            return False, "Missing or empty fileId"

        structured_data = payload.get("structuredData")
        if structured_data is None:
            return False, "Missing structuredData"
        if not isinstance(structured_data, dict):
            return False, "structuredData is not a dictionary"

        return True, None

    @property
    def last_failure_reason(self) -> str | None:
        """Return the last LLM failure reason, or None if no failure occurred.

        Used by Kafka integration to determine cv.analysis.failed event payload.
        """
        return self._last_failure_reason

    def analyze_sync(
        self,
        user_id: str,
        file_id: str,
        structured_data: dict[str, list[str]],
        jd_analysis_result: JDAnalysisResult | None = None,
        language_preference: str = "en",
    ) -> AnalysisResult:
        """Execute the full CV analysis pipeline synchronously.

        Routes to V2 3-Stage Pipeline for improved accuracy.
        Falls back to V1 if V2 fails.
        """
        # Use V2 pipeline
        try:
            from .service_v2 import CVAnalysisServiceV2
            v2 = CVAnalysisServiceV2(self._groq_client)
            result = v2.analyze_sync(
                user_id=user_id,
                file_id=file_id,
                structured_data=structured_data,
                language_preference=language_preference,
            )
            # Store result
            self._analysis_repository.store(user_id, file_id, result, result)
            return result
        except Exception as e:
            logger.warning(f"V2 pipeline failed, falling back to V1: {e}")
            return self._analyze_sync_v1(
                user_id, file_id, structured_data,
                jd_analysis_result, language_preference,
            )

    def _analyze_sync_v1(
        self,
        user_id: str,
        file_id: str,
        structured_data: dict[str, list[str]],
        jd_analysis_result: JDAnalysisResult | None = None,
        language_preference: str = "en",
    ) -> AnalysisResult:
        """Legacy V1 pipeline — fallback only."""
        start_time = time.time()
        self._last_failure_reason = None

        # Normalize language_preference: default to "en" if invalid
        if language_preference not in ("en", "vi"):
            language_preference = "en"

        extracted_text = self._derive_extracted_text(structured_data)
        experience_entries = structured_data.get("experience", [])
        skills = structured_data.get("skills", [])
        projects = structured_data.get("projects", [])

        # --- Phase 0: Filter and normalize skills ---
        # Remove sub-descriptions that are not real skill names
        skills = self._filter_valid_skills(skills)

        # Enrich structured_data with normalized skill info for better matching
        normalized_skills = self._normalize_skills(skills, experience_entries + projects)

        # --- Phase 1: Rule-based assessments (language-independent) ---
        completeness_report = RuleBasedAnalyzers.compute_completeness(
            structured_data, extracted_text
        )

        quantifiable_result = RuleBasedAnalyzers.compute_quantifiable_coverage(
            experience_entries
        )

        employment_gaps = RuleBasedAnalyzers.detect_employment_gaps(experience_entries)

        skills_analysis = RuleBasedAnalyzers.classify_skills_evidence(
            skills, experience_entries, projects, normalizer=self._skill_normalizer
        )

        confidence_result = RuleBasedAnalyzers.compute_confidence(
            structured_data, extracted_text
        )

        # Derive completeness score from completeness report (sections present / 6 * 100)
        sections_present = sum([
            completeness_report.contact_info,
            completeness_report.summary,
            completeness_report.skills,
            completeness_report.experience,
            completeness_report.education,
            completeness_report.projects,
        ])
        completeness_score = round(sections_present / 6 * 100)

        # --- Phase 2: 3-Agent Chained LLM Workflow ---

        # Agent 1: Skill verification (language-independent, run once)
        skill_verification = self._context_matcher.verify_skills(structured_data)

        # Detect role/level for Agent 2
        role, level = self._context_matcher.detect_role_and_level(structured_data)
        role_focus = self._context_matcher.get_role_focus(role)

        # Lookup ESCO job context for target role
        from .job_context import find_job_context
        job_context = find_job_context(role, skills)

        # Agent 2: Technical review (single language based on preference)
        # Pass evidenced skills to prevent LLM from contradicting rule-based analysis
        evidenced_skill_names = [a.skill_name for a in skills_analysis.well_evidenced]
        review = self._technical_reviewer.review(
            extracted_text, structured_data,
            language=language_preference,
            role=role, level=level, role_focus=role_focus,
            job_context=job_context,
            evidenced_skills=evidenced_skill_names,
        )

        # Propagate failure reason from technical reviewer
        if self._technical_reviewer.last_failure_reason:
            self._last_failure_reason = self._technical_reviewer.last_failure_reason

        # Merge skill_verification into review
        review["skill_verification"] = skill_verification

        # Agent 3: Interview questions (run once)
        interview_questions = self._call_interview_generator(
            structured_data, skills_analysis
        )

        # --- Job Match Analysis (language-independent) ---
        job_match_report, missing_skills_analysis = self._job_match_analyzer.compute(
            structured_data, jd_analysis_result
        )

        # Build AnalysisResult for preferred language
        result = self._result_builder.build(
            user_id=user_id,
            file_id=file_id,
            language=language_preference,
            llm_result=review,
            completeness_report=completeness_report,
            completeness_score=completeness_score,
            quantifiable_result=quantifiable_result,
            employment_gaps=employment_gaps,
            skills_analysis=skills_analysis,
            confidence_result=confidence_result,
            job_match_report=job_match_report,
            missing_skills_analysis=missing_skills_analysis,
            start_time=start_time,
            interview_questions=interview_questions,
        )

        # Store result (both slots get same result for now — dual-language can be added later)
        self._analysis_repository.store(user_id, file_id, result, result)

        # Validate consistency and remove contradictions
        result = self._validator.validate(result)

        return result

    def _derive_extracted_text(self, structured_data: dict[str, list[str]]) -> str:
        """Join all structured_data values into a single text block."""
        parts: list[str] = []
        for entries in structured_data.values():
            for entry in entries:
                parts.append(entry)
        return " ".join(parts)

    def _filter_valid_skills(self, raw_skills: list[str]) -> list[str]:
        """Filter out sub-descriptions that are not real skill names.

        Removes items like 'volumes', 'branching', 'merging', 'workflow',
        'multi-stage builds' that are sub-details, not standalone skills.
        Also cleans up malformed entries from LLM parsing.
        """
        import re

        _NON_SKILL_PATTERNS = {
            "volumes", "branching", "merging", "workflow", "multi-stage builds",
            "domain-based routing configuration", "deployment strategies",
            "running non-root users", "images", "containers", "pods",
            "services", "ingress", "configmaps", "secrets", "nodeport",
            "networking", "volumes", "container orchestration",
        }

        filtered: list[str] = []
        for skill in raw_skills:
            # Clean up: remove trailing punctuation, parentheses fragments
            skill = re.sub(r'[.)\]]+$', '', skill).strip()
            skill = re.sub(r'^[(\[]+', '', skill).strip()

            skill_lower = skill.lower().strip()

            # Skip empty or very short items
            if len(skill_lower) < 2:
                continue
            # Skip known non-skill sub-descriptions
            if skill_lower in _NON_SKILL_PATTERNS:
                continue
            # Skip items that are too long (>6 words) — likely a sentence fragment
            if len(skill_lower.split()) > 6:
                continue
            # Skip items that end with common sentence patterns
            if skill_lower.endswith(('.', ':', ';')):
                continue

            filtered.append(skill)

        return filtered

    def _normalize_skills(
        self, raw_skills: list[str], descriptions: list[str]
    ) -> dict[str, str | None]:
        """Normalize raw skill strings via Skill Graph.

        Returns a dict mapping raw_skill → canonical_id (or None if unrecognized).
        Also logs skills found in descriptions but not listed (for implicit detection).
        """
        result: dict[str, str | None] = {}
        for skill in raw_skills:
            canonical_id = self._skill_normalizer.normalize(skill)
            result[skill] = canonical_id

        # Also extract skills from descriptions for richer context
        combined_text = " ".join(descriptions)
        extracted_from_text = self._skill_normalizer.extract_skills(combined_text)

        logger.debug(
            f"Skill normalization: {len(raw_skills)} listed, "
            f"{sum(1 for v in result.values() if v)} recognized, "
            f"{len(extracted_from_text)} found in text"
        )
        return result

    def _call_interview_generator(
        self,
        structured_data: dict[str, list[str]],
        skills_analysis: SkillsAnalysisResult,
    ) -> list[InterviewQuestion]:
        """Agent 3: Generate personalized interview questions via dedicated LLM call.

        Uses skill analysis to focus questions on well-evidenced skills and
        probe unsupported claims. Model: llama-3.1-8b-instant (fast).
        """
        well_evidenced = [a.skill_name for a in skills_analysis.well_evidenced[:8]]
        unsupported = [a.skill_name for a in skills_analysis.unsupported[:5]]
        experience = structured_data.get("experience", [])

        if not well_evidenced and not unsupported:
            return []

        prompt = f"""Generate 5 technical interview questions for a candidate based on their CV analysis.

WELL-EVIDENCED SKILLS (ask deeper questions):
{chr(10).join(f'- {s}' for s in well_evidenced) if well_evidenced else '- None'}

UNSUPPORTED/WEAK SKILLS (probe to verify):
{chr(10).join(f'- {s}' for s in unsupported) if unsupported else '- None'}

EXPERIENCE CONTEXT:
{chr(10).join(f'- {e[:200]}' for e in experience[:5])}

Generate a JSON object with key "questions" containing an array of 5 questions. Each question has:
- "question": the interview question (specific to their experience)
- "target_skill": which skill this tests
- "difficulty": "medium" or "hard"
- "follow_up": a follow-up question to dig deeper

Rules:
- 3 questions should target well-evidenced skills (test depth)
- 2 questions should target unsupported skills (verify claims)
- Questions must reference their specific experience/projects
- Avoid generic questions like "tell me about yourself"

Return ONLY the JSON object."""

        try:
            from .models import InterviewQuestion as IQ

            result = self._groq_client.generate_json(
                system_prompt="You are a senior technical interviewer. Generate specific, probing interview questions based on CV analysis.",
                user_prompt=prompt,
                temperature=0.5,
                model="llama-3.1-8b-instant",
            )

            raw_questions = []
            if isinstance(result, dict) and "questions" in result:
                raw_questions = result["questions"]
            elif isinstance(result, list):
                raw_questions = result

            questions: list[InterviewQuestion] = []
            for q in raw_questions[:5]:
                if isinstance(q, dict) and "question" in q:
                    questions.append(IQ(
                        question=q.get("question", ""),
                        target_skill=q.get("target_skill", ""),
                        difficulty=q.get("difficulty", "medium"),
                        follow_up=q.get("follow_up", ""),
                    ))

            return questions
        except Exception as e:
            logger.warning(f"Interview generator agent failed: {e}")
            return []


    # --- Backward-compatible delegation methods for tests ---
    # These delegate to the new agent modules but preserve the old interface.

    def _finalize_suggestions(
        self,
        llm_suggestions: list,
        ats_score: int,
        job_match_score: int | None,
        quantifiable_ratio: int,
    ) -> list:
        """Delegate to ResultBuilder.finalize_suggestions."""
        return self._result_builder.finalize_suggestions(
            llm_suggestions, ats_score, job_match_score, quantifiable_ratio
        )

    def _compute_job_match(
        self,
        structured_data: dict[str, list[str]],
        jd_analysis_result: JDAnalysisResult | None,
    ) -> tuple:
        """Delegate to JobMatchAnalyzer.compute."""
        return self._job_match_analyzer.compute(structured_data, jd_analysis_result)

    def _parse_layout_evaluation(self, llm_result: dict, missing_sections: list[str]):
        """Delegate to ResultBuilder.parse_layout_evaluation."""
        return self._result_builder.parse_layout_evaluation(llm_result, missing_sections)

    def _parse_weakness_report(self, llm_result: dict, employment_gaps: list) -> list:
        """Delegate to ResultBuilder.parse_weakness_report."""
        return self._result_builder.parse_weakness_report(llm_result, employment_gaps)

    def _parse_improvement_suggestions(self, llm_result: dict) -> list:
        """Delegate to ResultBuilder.parse_improvement_suggestions."""
        return self._result_builder.parse_improvement_suggestions(llm_result)

    def _parse_competency_profile(self, llm_result: dict):
        """Delegate to ResultBuilder.parse_competency_profile."""
        return self._result_builder.parse_competency_profile(llm_result)

    def _parse_evidence_support(self, llm_result: dict) -> list:
        """Delegate to ResultBuilder.parse_evidence_support."""
        return self._result_builder.parse_evidence_support(llm_result)

    def _apply_llm_skill_overrides(self, skills_analysis, llm_result: dict):
        """Delegate to ResultBuilder.apply_llm_skill_overrides."""
        return self._result_builder.apply_llm_skill_overrides(skills_analysis, llm_result)

    def _validate_consistency(self, result):
        """Delegate to ResultValidator.validate."""
        return self._validator.validate(result)

    def _ensure_evidence_completeness(self, result):
        """Delegate to ResultBuilder.ensure_evidence_completeness."""
        return self._result_builder.ensure_evidence_completeness(result)

    def _build_analysis_result(self, **kwargs):
        """Delegate to ResultBuilder.build."""
        return self._result_builder.build(**kwargs)

    def _build_system_prompt(self, language: str = "en", **kwargs) -> str:
        """Delegate to TechnicalReviewer._build_system_prompt."""
        return self._technical_reviewer._build_system_prompt(language=language, **kwargs)

    def _build_user_prompt(self, extracted_text: str, structured_data: dict) -> str:
        """Delegate to TechnicalReviewer._build_user_prompt."""
        return self._technical_reviewer._build_user_prompt(extracted_text, structured_data)

    def _fallback_llm_result(self) -> dict:
        """Delegate to TechnicalReviewer._fallback_result."""
        return self._technical_reviewer._fallback_result()

    def _call_context_matcher(self, structured_data: dict[str, list[str]]) -> list[dict]:
        """Delegate to ContextMatcher.verify_skills."""
        return self._context_matcher.verify_skills(structured_data)

    def _detect_role_and_level(self, structured_data: dict[str, list[str]]) -> tuple[str, str]:
        """Delegate to ContextMatcher.detect_role_and_level."""
        return self._context_matcher.detect_role_and_level(structured_data)

    def _get_role_focus(self, role: str) -> str:
        """Delegate to ContextMatcher.get_role_focus."""
        return self._context_matcher.get_role_focus(role)
