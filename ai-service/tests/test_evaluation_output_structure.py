"""Property tests for evaluation output structure completeness (Property 7).

**Validates: Requirements 4.8, 14.1**

Property 7: Evaluation Output Structure Completeness
For any answer evaluation performed by the AI Service, the returned result SHALL contain
a numeric score in the range [0.0, 10.0], a non-empty list of strengths, a non-empty list
of weaknesses, a non-empty list of improvement suggestions, and optionally a follow-up
suggestion. No required field SHALL be null or absent.

Uses hypothesis to generate varied LLM responses (including edge cases like out-of-range
scores, empty lists, invalid types) and verifies that evaluate_answer() always produces
a structurally valid EvaluationResponse regardless of LLM output quality.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from hypothesis import given, settings, assume
from hypothesis import strategies as st

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from interview.llm_service import LLMService

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2


# ============================================================
# Custom Hypothesis Strategies
# ============================================================

# Strategy for realistic words (alphanumeric with spaces)
_word_chars = st.sampled_from(
    "abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ"
)

# Strategy for a single word (3-15 chars)
word_strategy = st.text(
    alphabet=st.characters(whitelist_categories=("L",)),
    min_size=3,
    max_size=15,
)

# Strategy for a sentence (a few words joined)
sentence_strategy = st.lists(
    word_strategy, min_size=2, max_size=12
).map(lambda words: " ".join(words))

# Strategy for a paragraph (a few sentences joined)
paragraph_strategy = st.lists(
    sentence_strategy, min_size=1, max_size=5
).map(lambda sentences: ". ".join(sentences) + ".")


# --- Job Description strategy (up to 5000 words) ---
# Uses structured generation for meaningful shrinking
job_title_strategy = st.sampled_from([
    "Software Engineer", "Senior Backend Developer", "Data Scientist",
    "DevOps Engineer", "Full Stack Developer", "ML Engineer",
    "Cloud Architect", "Platform Engineer", "Site Reliability Engineer",
])

job_requirement_strategy = sentence_strategy

job_description_strategy = st.builds(
    lambda title, reqs, responsibilities, quals: (
        f"Job Title: {title}\n\n"
        f"Requirements:\n" + "\n".join(f"- {r}" for r in reqs) + "\n\n"
        f"Responsibilities:\n" + "\n".join(f"- {r}" for r in responsibilities) + "\n\n"
        f"Qualifications:\n" + "\n".join(f"- {q}" for q in quals)
    ),
    title=job_title_strategy,
    reqs=st.lists(sentence_strategy, min_size=2, max_size=20),
    responsibilities=st.lists(sentence_strategy, min_size=2, max_size=20),
    quals=st.lists(sentence_strategy, min_size=1, max_size=10),
)


# --- CVProcessingResult strategy (multi-section structured data) ---
skill_strategy = st.sampled_from([
    "Python", "Java", "Go", "TypeScript", "React", "Node.js", "AWS",
    "Docker", "Kubernetes", "PostgreSQL", "Redis", "Kafka", "gRPC",
    "Machine Learning", "System Design", "CI/CD", "Terraform", "GraphQL",
])

experience_entry_strategy = st.builds(
    lambda years, role, company: f"{years} years as {role} at {company}",
    years=st.integers(min_value=1, max_value=20),
    role=st.sampled_from([
        "Software Engineer", "Backend Developer", "Tech Lead",
        "Senior Developer", "Staff Engineer", "Principal Engineer",
    ]),
    company=st.text(
        alphabet=st.characters(whitelist_categories=("L",)),
        min_size=3,
        max_size=20,
    ),
)

education_entry_strategy = st.sampled_from([
    "BSc Computer Science", "MSc Software Engineering",
    "PhD Machine Learning", "BSc Mathematics",
    "MSc Data Science", "BSc Electrical Engineering",
])

cv_data_strategy = st.builds(
    lambda skills, experience, education, raw_text: pb2.CVData(
        skills=skills,
        experience=experience,
        education=education,
        raw_text=raw_text,
    ),
    skills=st.lists(skill_strategy, min_size=1, max_size=15, unique=True),
    experience=st.lists(experience_entry_strategy, min_size=1, max_size=5),
    education=st.lists(education_entry_strategy, min_size=1, max_size=3),
    raw_text=paragraph_strategy,
)

# Strategy for competencies
competency_strategy = st.sampled_from([
    "system design", "algorithms", "data structures", "distributed systems",
    "cloud architecture", "testing", "leadership", "communication",
    "problem solving", "database design", "networking", "security",
])

competencies_strategy = st.lists(competency_strategy, min_size=1, max_size=6, unique=True)


# --- EvaluationRequest strategy ---
evaluation_request_strategy = st.builds(
    lambda session_id, question_id, question_text, answer_text, jd_text, competencies, cv_data: (
        pb2.EvaluationRequest(
            question_id=question_id,
            session_id=session_id,
            question_text=question_text,
            answer_text=answer_text,
            job_description_text=jd_text,
            competencies=competencies,
        ),
        cv_data,  # Keep cv_data for context even though not directly in request
    ),
    session_id=st.uuids().map(str),
    question_id=st.uuids().map(str),
    question_text=sentence_strategy,
    answer_text=paragraph_strategy,
    jd_text=job_description_strategy,
    competencies=competencies_strategy,
    cv_data=cv_data_strategy,
)


# --- LLM Response strategies (simulating varied Ollama outputs) ---

# Strategy for score values the LLM might produce (including edge cases)
llm_score_strategy = st.one_of(
    st.floats(min_value=-100.0, max_value=100.0, allow_nan=False, allow_infinity=False),
    st.integers(min_value=-50, max_value=50).map(float),
    st.just("invalid"),  # Non-numeric
    st.just(None),  # Missing
    st.just("7.5"),  # String number
)

# Strategy for list items the LLM might return
feedback_item_strategy = sentence_strategy

# Strategy for lists the LLM might return (including empty/invalid cases)
llm_list_strategy = st.one_of(
    st.lists(feedback_item_strategy, min_size=0, max_size=5),
    st.just(None),  # LLM returns null
    st.just("not a list"),  # LLM returns string instead of list
    st.just([]),  # Empty list
    st.lists(st.one_of(st.just(""), st.just(None), feedback_item_strategy), min_size=0, max_size=5),
)

# Strategy for follow_up_suggestion (optional field)
follow_up_strategy = st.one_of(
    sentence_strategy,
    st.just(""),
    st.just(None),
    st.just(123),  # Non-string type
)

# Strategy for a complete LLM evaluation JSON response (varied quality)
llm_evaluation_response_strategy = st.fixed_dictionaries({
    "score": llm_score_strategy,
    "strengths": llm_list_strategy,
    "weaknesses": llm_list_strategy,
    "improvement_suggestions": llm_list_strategy,
    "follow_up_suggestion": follow_up_strategy,
})


# ============================================================
# Helpers
# ============================================================


def make_ollama_response(llm_json: dict) -> httpx.Response:
    """Create a mock Ollama HTTP response from a dict representing the LLM output."""
    response_text = json.dumps(llm_json)
    return httpx.Response(
        status_code=200,
        json={"response": response_text},
        request=httpx.Request("POST", "http://test-ollama:11434/api/generate"),
    )


# ============================================================
# Property Tests
# ============================================================


class TestEvaluationOutputStructureCompleteness:
    """Property 7: Evaluation Output Structure Completeness.

    **Validates: Requirements 4.8, 14.1**

    For any answer evaluation performed by the AI Service, the returned result
    SHALL contain a numeric score in the range [0.0, 10.0], a non-empty list of
    strengths, a non-empty list of weaknesses, a non-empty list of improvement
    suggestions, and optionally a follow-up suggestion. No required field SHALL
    be null or absent.
    """

    @pytest.fixture(autouse=True)
    def setup_service(self):
        """Create LLMService for each test."""
        self.service = LLMService(ollama_url="http://test-ollama:11434", model="test-model")
        yield
        self.service.shutdown()

    @given(
        request_data=evaluation_request_strategy,
        llm_response=llm_evaluation_response_strategy,
    )
    @settings(max_examples=200)
    def test_evaluation_always_has_valid_score_range(
        self,
        request_data: tuple,
        llm_response: dict,
    ):
        """For any LLM response, the evaluation score SHALL always be in [0.0, 10.0].

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        assert isinstance(result.score, float), "Score must be a float"
        assert 0.0 <= result.score <= 10.0, (
            f"Score {result.score} is outside [0.0, 10.0] range"
        )

    @given(
        request_data=evaluation_request_strategy,
        llm_response=llm_evaluation_response_strategy,
    )
    @settings(max_examples=200)
    def test_evaluation_always_has_non_empty_strengths(
        self,
        request_data: tuple,
        llm_response: dict,
    ):
        """For any LLM response, the strengths list SHALL always be non-empty.

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        assert len(result.strengths) >= 1, "Strengths list must be non-empty"
        for item in result.strengths:
            assert isinstance(item, str), "Each strength must be a string"
            assert len(item) > 0, "Each strength must be non-empty"

    @given(
        request_data=evaluation_request_strategy,
        llm_response=llm_evaluation_response_strategy,
    )
    @settings(max_examples=200)
    def test_evaluation_always_has_non_empty_weaknesses(
        self,
        request_data: tuple,
        llm_response: dict,
    ):
        """For any LLM response, the weaknesses list SHALL always be non-empty.

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        assert len(result.weaknesses) >= 1, "Weaknesses list must be non-empty"
        for item in result.weaknesses:
            assert isinstance(item, str), "Each weakness must be a string"
            assert len(item) > 0, "Each weakness must be non-empty"

    @given(
        request_data=evaluation_request_strategy,
        llm_response=llm_evaluation_response_strategy,
    )
    @settings(max_examples=200)
    def test_evaluation_always_has_non_empty_improvement_suggestions(
        self,
        request_data: tuple,
        llm_response: dict,
    ):
        """For any LLM response, the improvement_suggestions list SHALL always be non-empty.

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        assert len(result.improvement_suggestions) >= 1, (
            "Improvement suggestions list must be non-empty"
        )
        for item in result.improvement_suggestions:
            assert isinstance(item, str), "Each improvement suggestion must be a string"
            assert len(item) > 0, "Each improvement suggestion must be non-empty"

    @given(
        request_data=evaluation_request_strategy,
        llm_response=llm_evaluation_response_strategy,
    )
    @settings(max_examples=200)
    def test_evaluation_follow_up_is_string_if_present(
        self,
        request_data: tuple,
        llm_response: dict,
    ):
        """For any LLM response, the follow_up_suggestion SHALL be a string (possibly empty).
        It SHALL never be null or a non-string type in the output.

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        assert isinstance(result.follow_up_suggestion, str), (
            f"follow_up_suggestion must be a string, got {type(result.follow_up_suggestion)}"
        )

    @given(
        request_data=evaluation_request_strategy,
        llm_response=llm_evaluation_response_strategy,
    )
    @settings(max_examples=200)
    def test_evaluation_output_structure_complete(
        self,
        request_data: tuple,
        llm_response: dict,
    ):
        """For any answer evaluation, the result SHALL contain ALL required fields:
        score in [0,10], non-empty strengths, non-empty weaknesses, non-empty
        improvement_suggestions, and a string follow_up_suggestion.

        This is the combined completeness property - verifying all structural
        guarantees hold simultaneously.

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        # Score in valid range
        assert isinstance(result.score, float)
        assert 0.0 <= result.score <= 10.0

        # Non-empty lists of non-empty strings
        assert len(result.strengths) >= 1
        assert all(isinstance(s, str) and len(s) > 0 for s in result.strengths)

        assert len(result.weaknesses) >= 1
        assert all(isinstance(w, str) and len(w) > 0 for w in result.weaknesses)

        assert len(result.improvement_suggestions) >= 1
        assert all(
            isinstance(i, str) and len(i) > 0 for i in result.improvement_suggestions
        )

        # Follow-up is a string (may be empty)
        assert isinstance(result.follow_up_suggestion, str)

    @given(
        request_data=evaluation_request_strategy,
        score=st.floats(min_value=-1000.0, max_value=1000.0, allow_nan=False, allow_infinity=False),
    )
    @settings(max_examples=100)
    def test_score_clamping_for_any_numeric_value(
        self,
        request_data: tuple,
        score: float,
    ):
        """For any numeric score value returned by the LLM (no matter how extreme),
        the output score SHALL be clamped to [0.0, 10.0].

        **Validates: Requirements 4.8, 14.1**
        """
        request, _ = request_data
        llm_response = {
            "score": score,
            "strengths": ["Good understanding"],
            "weaknesses": ["Could improve"],
            "improvement_suggestions": ["Study more"],
            "follow_up_suggestion": "Tell me more.",
        }
        mock_response = make_ollama_response(llm_response)

        with patch.object(self.service._client, "post", return_value=mock_response):
            result = self.service.evaluate_answer(request)

        assert 0.0 <= result.score <= 10.0
        # Verify clamping behavior
        expected = max(0.0, min(10.0, score))
        assert abs(result.score - expected) < 1e-9

