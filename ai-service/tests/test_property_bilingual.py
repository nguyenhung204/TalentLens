"""Property-based tests for bilingual output correctness (Property 28).

**Validates: Requirements 14.1, 14.4, 4.5, 4.6**
"""

from __future__ import annotations

import re
import unicodedata
from unittest.mock import MagicMock, patch

from hypothesis import given, settings, assume
from hypothesis import strategies as st

from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.service import CVAnalysisService


# --- Vietnamese diacritical detection ---

# Vietnamese-specific characters with diacritical marks
_VIETNAMESE_DIACRITICAL_PATTERN = re.compile(
    r"[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợ"
    r"ùúủũụưứừửữựỳýỷỹỵđÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬÈÉẺẼẸÊẾỀỂỄỆ"
    r"ÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰỲÝỶỸỴĐ]"
)

# Common technical terms that should be preserved unchanged in both languages
_TECHNICAL_TERMS = [
    "Python", "JavaScript", "TypeScript", "React", "Docker", "Kubernetes",
    "PostgreSQL", "MongoDB", "Redis", "AWS", "Azure", "Node.js", "FastAPI",
    "Django", "Flask", "Spring Boot", "Java", "C++", "Golang", "Rust",
    "GraphQL", "REST", "gRPC", "CI/CD", "Git", "Linux", "TensorFlow",
    "PyTorch", "Kafka", "RabbitMQ", "Elasticsearch", "Next.js",
]


def _contains_vietnamese_diacritics(text: str) -> bool:
    """Check if text contains Vietnamese-specific diacritical characters."""
    return bool(_VIETNAMESE_DIACRITICAL_PATTERN.search(text))


def _extract_non_technical_prose(text: str, technical_terms: list[str]) -> str:
    """Remove known technical terms from text to isolate non-technical prose."""
    result = text
    for term in technical_terms:
        result = result.replace(term, "")
    return result


def _make_service(config: CVAnalysisConfig | None = None) -> CVAnalysisService:
    """Create a CVAnalysisService with mocked dependencies for unit testing."""
    groq_client = MagicMock()
    analysis_repository = MagicMock()
    cfg = config or CVAnalysisConfig()
    return CVAnalysisService(groq_client, analysis_repository, cfg)


# --- Sample Vietnamese LLM responses ---

def _make_vietnamese_llm_result(tech_terms: list[str]) -> dict:
    """Build a mock LLM response in Vietnamese with technical terms preserved."""
    terms_str = ", ".join(tech_terms) if tech_terms else "Python"
    return {
        "ats_sub_scores": {
            "structure": 70,
            "readability": 65,
            "keyword_coverage": 60,
        },
        "layout_evaluation": {
            "quality_rating": "good",
            "section_ordering_assessment": "Bố cục được sắp xếp hợp lý với các phần chính",
            "content_density_assessment": "Mật độ nội dung phù hợp",
            "whitespace_balance_assessment": "Khoảng trắng cân đối",
            "information_hierarchy_assessment": "Phân cấp thông tin rõ ràng",
            "commentary": f"CV có cấu trúc tốt, thể hiện kinh nghiệm với {terms_str}. Cần cải thiện phần mô tả.",
        },
        "weaknesses": [
            {
                "weakness_type": "vague_description",
                "severity": "major",
                "description": f"Mô tả kinh nghiệm với {terms_str} thiếu số liệu cụ thể và thành tựu đo lường được.",
                "affected_section": "Experience",
                "evidence": {
                    "evidence_type": "experience_entry",
                    "source_text": f"Làm việc với {terms_str} trong dự án lớn",
                    "conclusion_reference": "Mô tả mơ hồ thiếu thành tựu",
                    "evidence_status": "sufficient",
                },
            },
        ],
        "improvement_suggestions": [
            {
                "section_reference": "Experience",
                "issue": f"Mô tả kinh nghiệm {terms_str} chưa có số liệu cụ thể",
                "recommendation": "Thêm số liệu cụ thể: tỷ lệ phần trăm, doanh thu, số lượng người dùng",
                "priority": 1,
                "related_weakness_type": "vague_description",
            },
            {
                "section_reference": "Skills",
                "issue": "Kỹ năng chưa được phân loại theo mức độ thành thạo",
                "recommendation": "Phân loại kỹ năng thành các nhóm: chuyên môn, trung bình, cơ bản",
                "priority": 2,
                "related_weakness_type": None,
            },
            {
                "section_reference": "Summary",
                "issue": "Tóm tắt chuyên môn chưa nêu rõ mục tiêu nghề nghiệp",
                "recommendation": "Thêm mục tiêu nghề nghiệp rõ ràng và định hướng phát triển",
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
                        "source_text": f"Phát triển hệ thống backend với {terms_str}",
                        "conclusion_reference": "Trình độ Backend nâng cao",
                        "evidence_status": "sufficient",
                    }
                ],
            },
            "secondary_domains": [],
            "insufficient_evidence": False,
        },
        "evidence_references": [
            {
                "evidence_type": "experience_entry",
                "source_text": f"5 năm kinh nghiệm phát triển với {terms_str}",
                "conclusion_reference": "Đánh giá trình độ chuyên môn",
                "evidence_status": "sufficient",
            }
        ],
    }


def _make_english_llm_result(tech_terms: list[str]) -> dict:
    """Build a mock LLM response in English with technical terms preserved."""
    terms_str = ", ".join(tech_terms) if tech_terms else "Python"
    return {
        "ats_sub_scores": {
            "structure": 70,
            "readability": 65,
            "keyword_coverage": 60,
        },
        "layout_evaluation": {
            "quality_rating": "good",
            "section_ordering_assessment": "Sections are well-organized with logical flow",
            "content_density_assessment": "Content density is appropriate",
            "whitespace_balance_assessment": "Whitespace is well balanced",
            "information_hierarchy_assessment": "Information hierarchy is clear",
            "commentary": f"The CV is well-structured, showcasing experience with {terms_str}. Description improvements needed.",
        },
        "weaknesses": [
            {
                "weakness_type": "vague_description",
                "severity": "major",
                "description": f"Experience descriptions with {terms_str} lack quantifiable metrics and measurable achievements.",
                "affected_section": "Experience",
                "evidence": {
                    "evidence_type": "experience_entry",
                    "source_text": f"Worked with {terms_str} on large projects",
                    "conclusion_reference": "Vague description lacking achievements",
                    "evidence_status": "sufficient",
                },
            },
        ],
        "improvement_suggestions": [
            {
                "section_reference": "Experience",
                "issue": f"Experience with {terms_str} lacks quantifiable metrics",
                "recommendation": "Add specific metrics: percentages, revenue, user counts",
                "priority": 1,
                "related_weakness_type": "vague_description",
            },
            {
                "section_reference": "Skills",
                "issue": "Skills not categorized by proficiency level",
                "recommendation": "Categorize skills into groups: expert, intermediate, basic",
                "priority": 2,
                "related_weakness_type": None,
            },
            {
                "section_reference": "Summary",
                "issue": "Professional summary lacks clear career objective",
                "recommendation": "Add a clear career objective and growth direction",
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
                        "source_text": f"Developed backend systems using {terms_str}",
                        "conclusion_reference": "Advanced Backend proficiency",
                        "evidence_status": "sufficient",
                    }
                ],
            },
            "secondary_domains": [],
            "insufficient_evidence": False,
        },
        "evidence_references": [
            {
                "evidence_type": "experience_entry",
                "source_text": f"5 years of development experience with {terms_str}",
                "conclusion_reference": "Professional expertise assessment",
                "evidence_status": "sufficient",
            }
        ],
    }


# --- Strategies ---

tech_terms_strategy = st.lists(
    st.sampled_from(_TECHNICAL_TERMS),
    min_size=1,
    max_size=5,
    unique=True,
)

structured_data_strategy = st.fixed_dictionaries({
    "skills": st.lists(
        st.sampled_from(_TECHNICAL_TERMS),
        min_size=1,
        max_size=5,
        unique=True,
    ),
    "experience": st.lists(
        st.sampled_from([
            "Senior Backend Developer at TechCorp, 2020-2024",
            "Built microservices with Docker and Kubernetes",
            "Led team of 5 engineers developing REST APIs",
            "Improved system performance by 40%",
            "Developed data pipelines using Python and Kafka",
        ]),
        min_size=1,
        max_size=3,
    ),
    "projects": st.lists(
        st.sampled_from([
            "E-commerce platform with React and Node.js",
            "Real-time analytics dashboard using Python",
            "CI/CD pipeline automation with Docker",
        ]),
        min_size=0,
        max_size=2,
    ),
})


# --- Property 28 Tests ---


class TestPropertyBilingualOutputCorrectness:
    """Property 28: Language output correctness.

    For any Analysis_Result generated with Language_Preference "vi", all
    non-technical prose (suggestions, descriptions, commentary) SHALL contain
    Vietnamese language markers. For any Analysis_Result with Language_Preference
    "en", output SHALL not contain Vietnamese-specific diacritical characters in
    non-technical prose. Technical terms (programming languages, framework names)
    SHALL be preserved unchanged regardless of language.

    **Validates: Requirements 14.1, 14.4, 4.5, 4.6**
    """

    @given(
        tech_terms=tech_terms_strategy,
        structured_data=structured_data_strategy,
    )
    @settings(max_examples=100)
    def test_vietnamese_output_contains_vietnamese_markers(
        self,
        tech_terms: list[str],
        structured_data: dict[str, list[str]],
    ):
        """When language is 'vi', non-technical prose contains Vietnamese diacriticals."""
        service = _make_service()
        vi_llm_result = _make_vietnamese_llm_result(tech_terms)

        # Mock the Groq client to return Vietnamese content
        service._groq_client.generate_json.return_value = vi_llm_result

        result = service.analyze_sync(
            user_id="test-user",
            file_id="test-file",
            structured_data=structured_data,
            language_preference="vi",
        )

        # Check that Vietnamese result contains Vietnamese diacritical characters
        # in non-technical prose fields
        prose_fields = []

        # Layout commentary
        prose_fields.append(result.layout_evaluation.commentary)
        prose_fields.append(result.layout_evaluation.section_ordering_assessment)
        prose_fields.append(result.layout_evaluation.content_density_assessment)

        # Weakness descriptions
        for w in result.weakness_report:
            prose_fields.append(w.description)

        # Improvement suggestions
        for s in result.improvement_suggestions:
            prose_fields.append(s.issue)
            prose_fields.append(s.recommendation)

        # At least one non-technical prose field must contain Vietnamese diacritics
        has_vietnamese = any(
            _contains_vietnamese_diacritics(_extract_non_technical_prose(field, tech_terms))
            for field in prose_fields
            if field
        )
        assert has_vietnamese, (
            "Vietnamese output should contain Vietnamese diacritical characters "
            "in non-technical prose fields"
        )

    @given(
        tech_terms=tech_terms_strategy,
        structured_data=structured_data_strategy,
    )
    @settings(max_examples=100)
    def test_english_output_no_vietnamese_diacritics_in_prose(
        self,
        tech_terms: list[str],
        structured_data: dict[str, list[str]],
    ):
        """When language is 'en', non-technical prose has no Vietnamese diacritics."""
        service = _make_service()
        en_llm_result = _make_english_llm_result(tech_terms)

        # Mock: English for both calls (en first, vi second in analyze_sync)
        service._groq_client.generate_json.return_value = en_llm_result

        result = service.analyze_sync(
            user_id="test-user",
            file_id="test-file",
            structured_data=structured_data,
            language_preference="en",
        )

        # Check that English result does NOT contain Vietnamese diacritical chars
        # in non-technical prose
        prose_fields = []

        # Layout commentary
        prose_fields.append(result.layout_evaluation.commentary)
        prose_fields.append(result.layout_evaluation.section_ordering_assessment)
        prose_fields.append(result.layout_evaluation.content_density_assessment)
        prose_fields.append(result.layout_evaluation.whitespace_balance_assessment)
        prose_fields.append(result.layout_evaluation.information_hierarchy_assessment)

        # Weakness descriptions
        for w in result.weakness_report:
            prose_fields.append(w.description)

        # Improvement suggestions (issue + recommendation)
        for s in result.improvement_suggestions:
            prose_fields.append(s.issue)
            prose_fields.append(s.recommendation)

        for field in prose_fields:
            if field:
                non_technical = _extract_non_technical_prose(field, tech_terms)
                assert not _contains_vietnamese_diacritics(non_technical), (
                    f"English output should not contain Vietnamese diacritics "
                    f"in non-technical prose. Found in: '{field[:100]}'"
                )

    @given(
        tech_terms=tech_terms_strategy,
        structured_data=structured_data_strategy,
    )
    @settings(max_examples=100)
    def test_technical_terms_preserved_in_vietnamese_output(
        self,
        tech_terms: list[str],
        structured_data: dict[str, list[str]],
    ):
        """Technical terms are preserved unchanged in Vietnamese output."""
        service = _make_service()
        vi_llm_result = _make_vietnamese_llm_result(tech_terms)

        service._groq_client.generate_json.return_value = vi_llm_result

        result = service.analyze_sync(
            user_id="test-user",
            file_id="test-file",
            structured_data=structured_data,
            language_preference="vi",
        )

        # Collect all text content from the result
        all_text_fields = []
        all_text_fields.append(result.layout_evaluation.commentary)
        for w in result.weakness_report:
            all_text_fields.append(w.description)
        for s in result.improvement_suggestions:
            all_text_fields.append(s.issue)
            all_text_fields.append(s.recommendation)
        for e in result.evidence_support:
            all_text_fields.append(e.source_text)

        combined_text = " ".join(f for f in all_text_fields if f)

        # Verify each technical term used in the mock is preserved as-is
        for term in tech_terms:
            assert term in combined_text, (
                f"Technical term '{term}' should be preserved unchanged in "
                f"Vietnamese output but was not found in combined text"
            )

    @given(
        tech_terms=tech_terms_strategy,
        structured_data=structured_data_strategy,
    )
    @settings(max_examples=100)
    def test_technical_terms_preserved_in_english_output(
        self,
        tech_terms: list[str],
        structured_data: dict[str, list[str]],
    ):
        """Technical terms are preserved unchanged in English output."""
        service = _make_service()
        en_llm_result = _make_english_llm_result(tech_terms)

        service._groq_client.generate_json.return_value = en_llm_result

        result = service.analyze_sync(
            user_id="test-user",
            file_id="test-file",
            structured_data=structured_data,
            language_preference="en",
        )

        # Collect all text content from the result
        all_text_fields = []
        all_text_fields.append(result.layout_evaluation.commentary)
        for w in result.weakness_report:
            all_text_fields.append(w.description)
        for s in result.improvement_suggestions:
            all_text_fields.append(s.issue)
            all_text_fields.append(s.recommendation)
        for e in result.evidence_support:
            all_text_fields.append(e.source_text)

        combined_text = " ".join(f for f in all_text_fields if f)

        # Verify each technical term used in the mock is preserved as-is
        for term in tech_terms:
            assert term in combined_text, (
                f"Technical term '{term}' should be preserved unchanged in "
                f"English output but was not found in combined text"
            )

    @given(tech_terms=tech_terms_strategy)
    @settings(max_examples=100)
    def test_system_prompt_contains_language_instruction_vi(
        self,
        tech_terms: list[str],
    ):
        """System prompt for 'vi' includes Vietnamese generation instruction."""
        service = _make_service()
        prompt = service._build_system_prompt(language="vi")

        assert "Vietnamese" in prompt, (
            "System prompt for 'vi' must include Vietnamese language instruction"
        )
        # Must instruct to preserve technical terms
        assert "technical terms" in prompt.lower() or "Preserve technical" in prompt, (
            "System prompt for 'vi' must instruct to preserve technical terms"
        )

    @given(tech_terms=tech_terms_strategy)
    @settings(max_examples=100)
    def test_system_prompt_contains_language_instruction_en(
        self,
        tech_terms: list[str],
    ):
        """System prompt for 'en' includes English output instruction."""
        service = _make_service()
        prompt = service._build_system_prompt(language="en")

        assert "English" in prompt, (
            "System prompt for 'en' must include English language instruction"
        )
        # English prompt should NOT instruct Vietnamese generation
        assert "Vietnamese" not in prompt or "Generate" not in prompt.split("Vietnamese")[0][-50:], (
            "System prompt for 'en' should not instruct Vietnamese generation"
        )
