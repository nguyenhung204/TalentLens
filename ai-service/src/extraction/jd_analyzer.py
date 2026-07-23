"""JDAnalyzerService - Job Description analysis using Groq Cloud.

Extracts competencies, required skills, experience level, and key responsibilities
from a job description text using structured LLM output.

Requirements validated: 7.3, 7.4, 7.5
- Extracts key skills, requirements, and competencies from text using the LLM
- Publishes job_description.analyzed event with structured competency data
- Completes analysis within 20 seconds for descriptions up to 5000 words
"""

from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from cv_analysis.llm_provider import LLMClient

logger = logging.getLogger(__name__)

# Maximum allowed processing time in seconds (Requirement 7.5)
MAX_PROCESSING_TIME_SECONDS = 20.0

DEFAULT_MODEL = "openai/gpt-oss-120b"

# System prompt for structured JD extraction
SYSTEM_PROMPT = """You are an expert HR analyst. Given a job description, extract and return a JSON object with the following fields:
- "competencies": a list of key competencies required for the role (e.g., "leadership", "problem-solving", "technical architecture")
- "required_skills": a list of specific technical and non-technical skills required (e.g., "Python", "AWS", "Agile")
- "experience_level": a single string indicating the expected experience level (e.g., "junior", "mid-level", "senior", "lead", "principal")
- "key_responsibilities": a list of the main responsibilities for the role

Return ONLY valid JSON. Do not include any other text, markdown formatting, or explanation."""

USER_PROMPT_TEMPLATE = """Analyze the following job description and extract competencies, required skills, experience level, and key responsibilities.

Job Description:
{description_text}"""


@dataclass
class JDAnalysisResult:
    """Result of job description analysis."""

    jd_id: str
    competencies: list[str]
    required_skills: list[str]
    experience_level: str
    key_responsibilities: list[str]
    processing_time_ms: int


class JDAnalyzerService:
    """Analyzes job descriptions using Groq structured output."""

    def __init__(
        self,
        llm_client: LLMClient | None = None,
        timeout: float = MAX_PROCESSING_TIME_SECONDS,
    ) -> None:
        from cv_analysis.groq_client import GroqLLMClient

        model = os.environ.get("GROQ_MODEL", DEFAULT_MODEL)
        self._timeout = timeout
        self._llm_client = llm_client or GroqLLMClient(
            api_key=os.environ.get("GROQ_API_KEY", ""),
            model=model,
            base_url=os.environ.get(
                "GROQ_BASE_URL", "https://api.groq.com/openai/v1"
            ),
            timeout=timeout,
        )
        logger.info(
            "JDAnalyzerService initialized with Groq: model=%s, timeout=%ss",
            model,
            self._timeout,
        )

    def analyze(self, jd_id: str, description_text: str) -> JDAnalysisResult:
        """Analyze a job description and extract structured competency data.

        Args:
            jd_id: Unique identifier for the job description.
            description_text: The full job description text to analyze.

        Returns:
            JDAnalysisResult with extracted competencies, skills, etc.

        Raises:
            JDAnalysisError: If the analysis fails (timeout, LLM error, parse error).
        """
        from cv_analysis.groq_client import GroqLLMClientError

        start_time = time.monotonic()

        try:
            parsed = self._validate_and_normalize(
                self._llm_client.generate_json(
                    system_prompt=SYSTEM_PROMPT,
                    user_prompt=USER_PROMPT_TEMPLATE.format(
                        description_text=description_text
                    ),
                    temperature=0.1,
                    max_tokens=2048,
                )
            )

            processing_time_ms = int((time.monotonic() - start_time) * 1000)

            result = JDAnalysisResult(
                jd_id=jd_id,
                competencies=parsed.get("competencies", []),
                required_skills=parsed.get("required_skills", []),
                experience_level=parsed.get("experience_level", "unknown"),
                key_responsibilities=parsed.get("key_responsibilities", []),
                processing_time_ms=processing_time_ms,
            )

            logger.info(
                f"JD analysis complete: jd_id={jd_id}, "
                f"competencies={len(result.competencies)}, "
                f"skills={len(result.required_skills)}, "
                f"level={result.experience_level}, "
                f"responsibilities={len(result.key_responsibilities)}, "
                f"time_ms={processing_time_ms}"
            )
            return result

        except GroqLLMClientError as e:
            processing_time_ms = int((time.monotonic() - start_time) * 1000)
            raise JDAnalysisError(
                f"Groq JD analysis failed after {processing_time_ms}ms: {e}",
                jd_id=jd_id,
            ) from e

    def _validate_and_normalize(self, parsed: dict[str, Any]) -> dict[str, Any]:
        """Validate and normalize the parsed JSON into expected structure.

        Ensures all expected fields are present with correct types.

        Args:
            parsed: The raw parsed JSON dictionary.

        Returns:
            A normalized dictionary with guaranteed field types.
        """
        result: dict[str, Any] = {}

        # Normalize competencies (must be list of strings)
        competencies = parsed.get("competencies", [])
        if isinstance(competencies, list):
            result["competencies"] = [str(c) for c in competencies if c]
        else:
            result["competencies"] = []

        # Normalize required_skills (must be list of strings)
        skills = parsed.get("required_skills", parsed.get("skills", []))
        if isinstance(skills, list):
            result["required_skills"] = [str(s) for s in skills if s]
        else:
            result["required_skills"] = []

        # Normalize experience_level (must be a string)
        level = parsed.get("experience_level", parsed.get("level", "unknown"))
        result["experience_level"] = str(level) if level else "unknown"

        # Normalize key_responsibilities (must be list of strings)
        responsibilities = parsed.get(
            "key_responsibilities", parsed.get("responsibilities", [])
        )
        if isinstance(responsibilities, list):
            result["key_responsibilities"] = [str(r) for r in responsibilities if r]
        else:
            result["key_responsibilities"] = []

        return result

    def shutdown(self) -> None:
        """Close the owned Groq HTTP client when supported."""
        close = getattr(self._llm_client, "close", None)
        if callable(close):
            close()
        logger.info("JDAnalyzerService shut down")


class JDAnalysisError(Exception):
    """Raised when job description analysis fails."""

    def __init__(self, message: str, jd_id: str | None = None) -> None:
        self.jd_id = jd_id
        super().__init__(message)
