"""Tests for CVAnalysisService."""

from unittest.mock import MagicMock, patch

import pytest

from src.cv_analysis.repository import AnalysisRepository
from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.models import AnalysisResult
from src.cv_analysis.service import CVAnalysisService
from src.cv_analysis.groq_client import GroqLLMClient, GroqLLMClientError


@pytest.fixture
def mock_groq_client():
    """Create a mock GroqLLMClient that returns a realistic LLM response."""
    client = MagicMock(spec=GroqLLMClient)
    client.generate_json.return_value = {
        "ats_sub_scores": {
            "structure": 75,
            "readability": 80,
            "keyword_coverage": 60,
        },
        "layout_evaluation": {
            "quality_rating": "good",
            "section_ordering_assessment": "Standard chronological ordering",
            "content_density_assessment": "Adequate content density",
            "whitespace_balance_assessment": "Well-balanced whitespace",
            "information_hierarchy_assessment": "Clear hierarchy",
            "commentary": "Overall well-structured CV.",
        },
        "weaknesses": [
            {
                "weakness_type": "vague_description",
                "severity": "major",
                "description": "Experience entry lacks specific metrics",
                "affected_section": "Experience",
                "evidence": {
                    "evidence_type": "experience_entry",
                    "source_text": "Worked on backend systems",
                    "conclusion_reference": "Vague description without metrics",
                    "evidence_status": "sufficient",
                },
            },
        ],
        "improvement_suggestions": [
            {
                "section_reference": "Experience",
                "issue": "Lack of quantifiable achievements in experience entries",
                "recommendation": "Add metrics like percentages, user counts, or revenue numbers.",
                "priority": 1,
                "related_weakness_type": "vague_description",
            },
            {
                "section_reference": "Skills",
                "issue": "Skills listed without evidence in experience section",
                "recommendation": "Reference specific projects where each skill was applied.",
                "priority": 2,
                "related_weakness_type": "unsupported_skill",
            },
            {
                "section_reference": "Summary",
                "issue": "Summary is too generic",
                "recommendation": "Add specific role targets and years of experience.",
                "priority": 3,
                "related_weakness_type": None,
            },
        ],
        "competency_profile": {
            "primary_domain": {
                "domain": "Backend",
                "proficiency_level": "advanced",
                "confidence_score": 0.85,
                "evidence": [
                    {
                        "evidence_type": "experience_entry",
                        "source_text": "Built microservices with Python and FastAPI",
                        "conclusion_reference": "Backend domain proficiency",
                        "evidence_status": "sufficient",
                    }
                ],
            },
            "secondary_domains": [
                {
                    "domain": "DevOps",
                    "proficiency_level": "intermediate",
                    "confidence_score": 0.6,
                    "evidence": [
                        {
                            "evidence_type": "experience_entry",
                            "source_text": "Deployed services using Docker and Kubernetes",
                            "conclusion_reference": "DevOps domain proficiency",
                            "evidence_status": "sufficient",
                        }
                    ],
                }
            ],
            "insufficient_evidence": False,
        },
        "evidence_references": [
            {
                "evidence_type": "experience_entry",
                "source_text": "Built microservices with Python and FastAPI serving 100K users",
                "conclusion_reference": "Backend proficiency and scale evidence",
                "evidence_status": "sufficient",
            },
        ],
    }
    return client


@pytest.fixture
def config():
    return CVAnalysisConfig()


@pytest.fixture
def repository():
    return AnalysisRepository()


@pytest.fixture
def service(mock_groq_client, repository, config):
    return CVAnalysisService(
        groq_client=mock_groq_client,
        analysis_repository=repository,
        config=config,
    )


@pytest.fixture
def sample_structured_data():
    return {
        "contact_info": ["john.doe@email.com", "+1-555-0123"],
        "summary": ["Experienced backend developer with 5 years in Python"],
        "skills": ["Python", "FastAPI", "Docker", "Kubernetes", "PostgreSQL"],
        "experience": [
            "Jan 2020 - Present: Senior Backend Engineer at TechCorp. Built microservices with Python and FastAPI serving 100K users",
            "Mar 2018 - Dec 2019: Backend Developer at StartupXYZ. Worked on backend systems",
        ],
        "education": ["BSc Computer Science, MIT, 2018"],
        "projects": ["Open source CLI tool for API testing with 500+ GitHub stars"],
    }


class TestAnalyzeSync:
    """Tests for the analyze_sync orchestration method."""

    def test_returns_analysis_result(self, service, sample_structured_data):
        """analyze_sync returns a complete AnalysisResult."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        assert isinstance(result, AnalysisResult)
        assert result.user_id == "user-1"
        assert result.file_id == "file-1"
        assert result.language == "en"

    def test_sets_timestamp_and_duration(self, service, sample_structured_data):
        """analyze_sync populates duration and timestamp."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        assert result.analysis_duration_ms >= 0
        assert result.created_at != ""
        assert "T" in result.created_at  # ISO format

    def test_computes_ats_score_from_weights(self, service, sample_structured_data):
        """ATS overall score is computed using configured weights."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        ats = result.ats_compatibility
        # completeness_score = 6/6 * 100 = 100 (all sections present)
        # structure=75, readability=80, completeness=100, keyword_coverage=60
        # expected = round(0.30*75 + 0.25*80 + 0.25*100 + 0.20*60) = round(22.5 + 20 + 25 + 12) = 80
        assert ats.overall_score == 80
        assert ats.structure_score == 75
        assert ats.readability_score == 80
        assert ats.completeness_score == 100
        assert ats.keyword_coverage_score == 60

    def test_completeness_report_all_sections_present(self, service, sample_structured_data):
        """Completeness report shows all sections present when data has all sections."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        cr = result.cv_completeness
        assert cr.completeness_status == "complete"
        assert cr.missing_sections == []
        assert cr.contact_info is True
        assert cr.skills is True
        assert cr.experience is True

    def test_completeness_report_missing_sections(self, service):
        """Completeness report flags missing sections."""
        data = {
            "experience": ["Worked at TechCorp"],
            "skills": ["Python"],
        }

        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=data,
        )

        cr = result.cv_completeness
        assert cr.completeness_status == "incomplete"
        assert "contact_info" in cr.missing_sections
        assert "summary" in cr.missing_sections

    def test_layout_evaluation_parsed(self, service, sample_structured_data):
        """Layout evaluation is parsed from LLM response."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        layout = result.layout_evaluation
        assert layout.quality_rating == "good"
        assert layout.commentary == "Overall well-structured CV."

    def test_weakness_report_includes_llm_weaknesses(self, service, sample_structured_data):
        """Weaknesses from LLM are included in the report."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        assert len(result.weakness_report) >= 1
        types = [w.weakness_type for w in result.weakness_report]
        assert "vague_description" in types

    def test_improvement_suggestions_parsed(self, service, sample_structured_data):
        """Improvement suggestions are parsed from LLM and bounded."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        suggestions = result.improvement_suggestions
        assert 3 <= len(suggestions) <= 10
        assert suggestions[0].priority == 1
        assert len(suggestions[0].recommendation) <= 200

    def test_competency_profile_parsed(self, service, sample_structured_data):
        """Competency profile is parsed from LLM with primary and secondary domains."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        profile = result.competency_profile
        assert profile.primary_domain is not None
        assert profile.primary_domain.domain == "Backend"
        assert profile.primary_domain.proficiency_level == "advanced"
        assert 0.0 <= profile.primary_domain.confidence_score <= 1.0
        assert len(profile.secondary_domains) == 1
        assert profile.secondary_domains[0].domain == "DevOps"

    def test_evidence_support_parsed(self, service, sample_structured_data):
        """Evidence references from LLM are included."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        assert len(result.evidence_support) >= 1
        assert result.evidence_support[0].evidence_type == "experience_entry"

    def test_job_match_is_none_without_jd(self, service, sample_structured_data):
        """Job match report and missing skills are None without JD."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=None,
        )

        assert result.job_match_report is None
        assert result.missing_skills_analysis is None

    def test_confidence_is_between_zero_and_one(self, service, sample_structured_data):
        """Analysis confidence is computed and within [0.0, 1.0]."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        assert 0.0 <= result.analysis_confidence <= 1.0

    def test_scoring_breakdown_has_four_components(self, service, sample_structured_data):
        """ATS scoring breakdown contains exactly 4 components."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        breakdown = result.ats_compatibility.scoring_breakdown
        assert len(breakdown) == 4
        factors = {c.factor for c in breakdown}
        assert factors == {"structure", "readability", "completeness", "keyword_coverage"}


class TestLLMFallback:
    """Tests for graceful degradation when LLM is unavailable."""

    def test_returns_partial_result_on_llm_failure(self, repository, config):
        """When LLM fails, rule-based results are still returned."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError("Connection refused")

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"], "experience": ["Developer at Corp"]},
        )

        assert isinstance(result, AnalysisResult)
        # Rule-based fields should still be populated
        assert result.cv_completeness is not None
        assert result.quantifiable_achievement is not None
        assert result.skills_analysis is not None
        # LLM-dependent scores should be zero/fallback
        assert result.ats_compatibility.structure_score == 0
        assert result.ats_compatibility.readability_score == 0

    def test_fallback_provides_minimum_suggestions(self, repository, config):
        """Fallback provides at least 3 suggestions."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError("Timeout")

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"experience": ["Developer"]},
        )

        assert len(result.improvement_suggestions) >= 3


class TestEmptyInput:
    """Tests for handling empty or minimal CV data."""

    def test_empty_structured_data(self, service):
        """Empty structured_data produces valid result with low scores."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={},
        )

        assert isinstance(result, AnalysisResult)
        assert result.cv_completeness.completeness_status == "incomplete"
        assert result.quantifiable_achievement.total_entries == 0

    def test_single_section_data(self, service):
        """Single section still produces a valid result."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python", "Docker"]},
        )

        assert isinstance(result, AnalysisResult)
        assert result.skills_analysis is not None


class TestLLMRetryHandling:
    """Tests for LLM failure handling with retry logic (task 8.1)."""

    def test_retries_once_on_timeout_then_returns_fallback(self, repository, config):
        """Timeout triggers one retry. On second failure, returns fallback."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError(
            "Groq API timeout after 120s on model=llama", model="llama"
        )

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        # 2 calls per language × 2 attempts = 4 calls total
        assert client.generate_json.call_count == 4
        assert isinstance(result, AnalysisResult)
        assert service.last_failure_reason == "llm_timeout"

    def test_retries_once_on_http_error_then_returns_fallback(self, repository, config):
        """HTTP error (non-429) triggers one retry. On second failure, returns fallback."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError(
            "Groq API error: 500 - Internal Server Error",
            model="llama",
            status_code=500,
        )

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        assert client.generate_json.call_count == 4
        assert isinstance(result, AnalysisResult)
        assert service.last_failure_reason == "llm_error"

    def test_connection_refused_skips_retry_returns_partial(self, repository, config):
        """Connection refused skips retry and returns partial result immediately."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError(
            "Groq API connection failed for model=llama: Connection refused",
            model="llama",
        )

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        # 3 agents each attempt 1 call (no retry for connection errors):
        # Agent 1 (skill verification) + Agent 2 (technical review) + Agent 3 (interview)
        assert client.generate_json.call_count == 3
        assert isinstance(result, AnalysisResult)
        assert service.last_failure_reason == "llm_connection_refused"
        # Rule-based fields should still be populated
        assert result.cv_completeness is not None
        assert result.quantifiable_achievement is not None

    def test_rate_limit_all_models_exhausted_sets_failure_reason(self, repository, config):
        """When all models are rate limited (429), sets llm_rate_limit failure reason."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError(
            "All models rate limited (429). Tried: [model1, model2]",
            model="model2",
            status_code=429,
        )

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        assert isinstance(result, AnalysisResult)
        assert service.last_failure_reason == "llm_rate_limit"

    def test_json_parse_error_retries_once(self, repository, config):
        """Unparseable JSON response triggers one retry."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError(
            "Failed to parse JSON from Groq response (model=llama): invalid",
            model="llama",
        )

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        # 2 attempts per language = 4 calls
        assert client.generate_json.call_count == 4
        assert isinstance(result, AnalysisResult)
        assert service.last_failure_reason == "llm_json_parse_error"

    def test_succeeds_on_retry_after_first_timeout(self, repository, config):
        """If retry succeeds, returns normal result without failure flag."""
        client = MagicMock(spec=GroqLLMClient)
        # First call fails, second succeeds (for each language)
        good_response = {
            "ats_sub_scores": {"structure": 70, "readability": 80, "keyword_coverage": 60},
            "layout_evaluation": {
                "quality_rating": "good",
                "section_ordering_assessment": "OK",
                "content_density_assessment": "OK",
                "whitespace_balance_assessment": "OK",
                "information_hierarchy_assessment": "OK",
                "commentary": "Good CV.",
            },
            "weaknesses": [],
            "improvement_suggestions": [
                {"section_reference": "General", "issue": "Issue 1", "recommendation": "Fix it.", "priority": 1, "related_weakness_type": None},
                {"section_reference": "General", "issue": "Issue 2", "recommendation": "Fix it too.", "priority": 2, "related_weakness_type": None},
                {"section_reference": "General", "issue": "Issue 3", "recommendation": "And this.", "priority": 3, "related_weakness_type": None},
            ],
            "competency_profile": {"primary_domain": None, "secondary_domains": [], "insufficient_evidence": True},
            "evidence_references": [],
        }
        timeout_error = GroqLLMClientError(
            "Groq API timeout after 120s", model="llama"
        )
        # Pattern: fail, succeed, fail, succeed (2 languages × 2 attempts)
        client.generate_json.side_effect = [
            timeout_error, good_response, timeout_error, good_response
        ]

        service = CVAnalysisService(client, repository, config)
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        assert isinstance(result, AnalysisResult)
        # No failure reason set since retry succeeded
        assert service.last_failure_reason is None
        # LLM-provided score is used
        assert result.ats_compatibility.structure_score == 70

    def test_failure_reason_reset_between_calls(self, repository, config):
        """last_failure_reason is reset on each new analyze_sync call."""
        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.side_effect = GroqLLMClientError(
            "Groq API timeout after 120s", model="llama"
        )

        service = CVAnalysisService(client, repository, config)
        service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )
        assert service.last_failure_reason == "llm_timeout"

        # Now call succeeds
        good_response = {
            "ats_sub_scores": {"structure": 70, "readability": 80, "keyword_coverage": 60},
            "layout_evaluation": {"quality_rating": "good", "section_ordering_assessment": "", "content_density_assessment": "", "whitespace_balance_assessment": "", "information_hierarchy_assessment": "", "commentary": ""},
            "weaknesses": [],
            "improvement_suggestions": [
                {"section_reference": "General", "issue": "Issue 1", "recommendation": "Fix.", "priority": 1, "related_weakness_type": None},
                {"section_reference": "General", "issue": "Issue 2", "recommendation": "Fix.", "priority": 2, "related_weakness_type": None},
                {"section_reference": "General", "issue": "Issue 3", "recommendation": "Fix.", "priority": 3, "related_weakness_type": None},
            ],
            "competency_profile": {"primary_domain": None, "secondary_domains": [], "insufficient_evidence": True},
            "evidence_references": [],
        }
        client.generate_json.side_effect = None
        client.generate_json.return_value = good_response

        service.analyze_sync(
            user_id="user-2",
            file_id="file-2",
            structured_data={"skills": ["Python"]},
        )
        assert service.last_failure_reason is None


class TestJobMatchAnalysis:
    """Tests for _compute_job_match method."""

    def _make_jd_result(
        self,
        required_skills: list[str] | None = None,
        competencies: list[str] | None = None,
        key_responsibilities: list[str] | None = None,
    ):
        """Helper to create a JDAnalysisResult for testing."""
        from src.extraction.jd_analyzer import JDAnalysisResult

        return JDAnalysisResult(
            jd_id="jd-1",
            competencies=competencies or [],
            required_skills=required_skills or [],
            experience_level="senior",
            key_responsibilities=key_responsibilities or [],
            processing_time_ms=100,
        )

    def test_returns_none_when_no_jd(self, service, sample_structured_data):
        """Returns (None, None) when jd_analysis_result is None."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=None,
        )
        assert result.job_match_report is None
        assert result.missing_skills_analysis is None

    def test_returns_none_when_jd_has_no_content(self, service, sample_structured_data):
        """Returns (None, None) when JD has zero skills, competencies, and responsibilities."""
        jd = self._make_jd_result(
            required_skills=[], competencies=[], key_responsibilities=[]
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        assert result.job_match_report is None
        assert result.missing_skills_analysis is None

    def test_keyword_match_percentage(self, service, sample_structured_data):
        """keyword_match_percentage counts JD keywords found in CV text."""
        jd = self._make_jd_result(
            required_skills=["Python", "Java"],
            competencies=["Docker", "Rust"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        # "Python" and "Docker" are in CV, "Java" and "Rust" are not
        # 2/4 = 50%
        assert report.keyword_match_percentage == 50

    def test_skills_match_percentage(self, service, sample_structured_data):
        """skills_match_percentage checks skills in CV skills section and experience."""
        jd = self._make_jd_result(
            required_skills=["Python", "FastAPI", "Java", "Rust"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        # "Python" in skills, "FastAPI" in skills, "Java" not in CV, "Rust" not in CV
        # 2/4 = 50%
        assert report.skills_match_percentage == 50

    def test_responsibility_match_percentage(self, service):
        """responsibility_match_percentage uses keyword matching against experience."""
        data = {
            "skills": ["Python"],
            "experience": [
                "Built microservices handling high traffic",
                "Managed database migrations and schema design",
            ],
        }
        jd = self._make_jd_result(
            key_responsibilities=[
                "Build and maintain microservices",
                "Lead team of engineers",
                "Manage database operations",
            ],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        # "microservices" matches, "database" matches, "team" doesn't match clearly
        # 2/3 = 67%
        assert report.responsibility_match_percentage == 67

    def test_overall_job_match_score_uses_weights(self, service, sample_structured_data):
        """overall_job_match_score applies configured weights."""
        jd = self._make_jd_result(
            required_skills=["Python", "FastAPI", "Java", "Rust"],
            competencies=["Docker", "Scala"],
            key_responsibilities=["Build microservices"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        # Verify weighted formula
        expected = round(
            0.40 * report.skills_match_percentage
            + 0.35 * report.responsibility_match_percentage
            + 0.25 * report.keyword_match_percentage
        )
        assert report.overall_job_match_score == expected

    def test_weights_in_report_match_config(self, service, sample_structured_data):
        """JobMatchWeights in report match config values."""
        jd = self._make_jd_result(required_skills=["Python"])
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        assert report.weights.skills == 0.40
        assert report.weights.responsibility == 0.35
        assert report.weights.keyword == 0.25

    def test_missing_requirements_lists_unmatched_items(self, service, sample_structured_data):
        """missing_requirements contains JD items not found in CV."""
        jd = self._make_jd_result(
            required_skills=["Python", "Rust"],
            competencies=["Docker", "Scala"],
            key_responsibilities=["Build microservices", "Lead sales team"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        missing_reqs = report.missing_requirements
        missing_names = [r.requirement for r in missing_reqs]

        # Rust is missing as a skill
        assert "Rust" in missing_names
        # Scala is missing as a competency
        assert "Scala" in missing_names
        # "Python" should NOT be in missing (it's in CV)
        assert "Python" not in missing_names

    def test_missing_requirements_have_correct_types(self, service, sample_structured_data):
        """missing_requirements items have correct requirement_type."""
        jd = self._make_jd_result(
            required_skills=["Rust"],
            competencies=["Scala"],
            key_responsibilities=["Lead sales team"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        type_map = {r.requirement: r.requirement_type for r in report.missing_requirements}
        assert type_map["Rust"] == "skill"
        assert type_map["Scala"] == "competency"
        assert type_map["Lead sales team"] == "responsibility"

    def test_missing_skills_analysis_importance_scores(self, service, sample_structured_data):
        """Missing skills have correct importance_score and source_in_jd."""
        jd = self._make_jd_result(
            required_skills=["Rust", "Go"],
            competencies=["Scala"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        msa = result.missing_skills_analysis
        assert msa is not None

        skill_map = {s.skill_name: s for s in msa.missing_skills}

        # required_skills → importance_score=3, confidence=1.0
        assert skill_map["Rust"].importance_score == 3
        assert skill_map["Rust"].importance_confidence == 1.0
        assert skill_map["Rust"].source_in_jd == "required_skills"

        assert skill_map["Go"].importance_score == 3
        assert skill_map["Go"].importance_confidence == 1.0

        # competencies → importance_score=2, confidence=0.8
        assert skill_map["Scala"].importance_score == 2
        assert skill_map["Scala"].importance_confidence == 0.8
        assert skill_map["Scala"].source_in_jd == "competencies"

    def test_all_skills_matched_returns_empty_missing(self, service, sample_structured_data):
        """When all JD skills are in CV, missing lists are empty."""
        jd = self._make_jd_result(
            required_skills=["Python", "Docker"],
            competencies=["FastAPI"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        # All skills matched
        assert report.skills_match_percentage == 100
        # Missing skills list should be empty (all found)
        msa = result.missing_skills_analysis
        assert msa is not None
        assert len(msa.missing_skills) == 0

    def test_case_insensitive_matching(self, service):
        """Matching is case-insensitive."""
        data = {
            "skills": ["python", "DOCKER"],
            "experience": ["Built MICROSERVICES with python"],
        }
        jd = self._make_jd_result(
            required_skills=["Python", "Docker"],
            key_responsibilities=["Build microservices"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        assert report.skills_match_percentage == 100
        assert report.keyword_match_percentage == 100
        assert report.responsibility_match_percentage == 100

    def test_percentages_are_bounded_0_to_100(self, service, sample_structured_data):
        """All percentages are in [0, 100] range."""
        jd = self._make_jd_result(
            required_skills=["Python", "Docker", "Kubernetes"],
            competencies=["leadership", "communication"],
            key_responsibilities=["Build systems", "Manage teams"],
        )
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            jd_analysis_result=jd,
        )
        report = result.job_match_report
        assert report is not None
        assert 0 <= report.keyword_match_percentage <= 100
        assert 0 <= report.skills_match_percentage <= 100
        assert 0 <= report.responsibility_match_percentage <= 100
        assert 0 <= report.overall_job_match_score <= 100


class TestDualLanguageGeneration:
    """Tests for dual-language generation (task 6.2)."""

    def test_calls_llm_three_times_for_chained_agents(self, mock_groq_client, repository, config):
        """analyze_sync calls the Groq API 3 times: skill verification + technical review + interview."""
        service = CVAnalysisService(mock_groq_client, repository, config)
        service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        # Agent 1 (context matcher) + Agent 2 (technical reviewer) + Agent 3 (interview generator)
        assert mock_groq_client.generate_json.call_count == 3

    def test_stores_both_language_slots_in_repository(self, mock_groq_client, repository, config):
        """Both language slots are populated in the repository (same result for now)."""
        service = CVAnalysisService(mock_groq_client, repository, config)
        service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        result_en = repository.get("user-1", "file-1", "en")
        result_vi = repository.get("user-1", "file-1", "vi")
        assert result_en is not None
        assert result_vi is not None
        # Both slots store the same preferred-language result
        assert result_en.language == "en"
        assert result_vi.language == "en"

    def test_returns_english_by_default(self, service, sample_structured_data):
        """Default language_preference returns English version."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
        )

        assert result.language == "en"

    def test_returns_vietnamese_when_preference_is_vi(self, service, sample_structured_data):
        """language_preference='vi' returns Vietnamese version."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            language_preference="vi",
        )

        assert result.language == "vi"

    def test_defaults_to_english_for_invalid_language(self, service, sample_structured_data):
        """Invalid language_preference defaults to English."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            language_preference="fr",
        )

        assert result.language == "en"

    def test_defaults_to_english_for_empty_string(self, service, sample_structured_data):
        """Empty string language_preference defaults to English."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data=sample_structured_data,
            language_preference="",
        )

        assert result.language == "en"

    def test_system_prompt_includes_vietnamese_instruction(self, service):
        """Vietnamese system prompt includes Vietnamese language instruction."""
        prompt_vi = service._build_system_prompt(language="vi")

        assert "Vietnamese" in prompt_vi
        assert "Preserve technical terms" in prompt_vi

    def test_system_prompt_includes_english_instruction(self, service):
        """English system prompt includes English language instruction."""
        prompt_en = service._build_system_prompt(language="en")

        assert "ALL output in English" in prompt_en
        assert "Vietnamese" not in prompt_en

    def test_both_versions_have_same_rule_based_results(self, mock_groq_client, repository, config):
        """Rule-based results (completeness, quantifiable) are identical in both versions."""
        service = CVAnalysisService(mock_groq_client, repository, config)
        service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={
                "skills": ["Python", "Docker"],
                "experience": ["Built APIs serving 10K users"],
            },
        )

        result_en = repository.get("user-1", "file-1", "en")
        result_vi = repository.get("user-1", "file-1", "vi")

        # Rule-based fields should be identical
        assert result_en.cv_completeness == result_vi.cv_completeness
        assert result_en.quantifiable_achievement == result_vi.quantifiable_achievement
        assert result_en.analysis_confidence == result_vi.analysis_confidence

    def test_repository_exists_after_analysis(self, mock_groq_client, repository, config):
        """Repository reports existence after analysis completes."""
        service = CVAnalysisService(mock_groq_client, repository, config)
        service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={"skills": ["Python"]},
        )

        assert repository.exists("user-1", "file-1")
