"""JDAnalyzerService - Job Description analysis using LLM (Ollama).

Extracts competencies, required skills, experience level, and key responsibilities
from a job description text using the Ollama LLM HTTP API.

Requirements validated: 7.3, 7.4, 7.5
- Extracts key skills, requirements, and competencies from text using the LLM
- Publishes job_description.analyzed event with structured competency data
- Completes analysis within 20 seconds for descriptions up to 5000 words
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Maximum allowed processing time in seconds (Requirement 7.5)
MAX_PROCESSING_TIME_SECONDS = 20.0

# Default Ollama model for JD analysis
DEFAULT_MODEL = "llama3.2"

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
    """Analyzes job descriptions using Ollama LLM to extract structured competency data.

    Uses the Ollama HTTP API to send the job description text to a local LLM,
    then parses the structured output into a JDAnalysisResult.

    Configuration:
        ollama_url: Base URL for Ollama API (default: http://ollama:11434)
        model: Ollama model name to use (default: llama3.2)
    """

    def __init__(
        self,
        ollama_url: str = "http://ollama:11434",
        model: str = DEFAULT_MODEL,
        timeout: float = MAX_PROCESSING_TIME_SECONDS,
    ) -> None:
        """Initialize the JD Analyzer service.

        Args:
            ollama_url: Base URL for the Ollama HTTP API.
            model: Name of the Ollama model to use for analysis.
            timeout: Maximum time in seconds to wait for LLM response.
        """
        self._ollama_url = ollama_url.rstrip("/")
        self._model = model
        self._timeout = timeout
        self._client = httpx.Client(timeout=httpx.Timeout(timeout, connect=5.0))
        logger.info(
            f"JDAnalyzerService initialized: ollama_url={self._ollama_url}, "
            f"model={self._model}, timeout={self._timeout}s"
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
        start_time = time.monotonic()

        try:
            raw_response = self._call_ollama(description_text)
            parsed = self._parse_response(raw_response)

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

        except httpx.TimeoutException as e:
            processing_time_ms = int((time.monotonic() - start_time) * 1000)
            raise JDAnalysisError(
                f"LLM request timed out after {processing_time_ms}ms: {e}",
                jd_id=jd_id,
            ) from e
        except httpx.HTTPStatusError as e:
            processing_time_ms = int((time.monotonic() - start_time) * 1000)
            raise JDAnalysisError(
                f"Ollama API returned HTTP {e.response.status_code}: {e.response.text}",
                jd_id=jd_id,
            ) from e
        except httpx.HTTPError as e:
            processing_time_ms = int((time.monotonic() - start_time) * 1000)
            raise JDAnalysisError(
                f"HTTP error communicating with Ollama: {e}",
                jd_id=jd_id,
            ) from e

    def _call_ollama(self, description_text: str) -> str:
        """Send the job description to Ollama and return the raw LLM response text.

        Uses the /api/generate endpoint with streaming disabled for simplicity.

        Args:
            description_text: The job description text.

        Returns:
            The raw text response from the LLM.
        """
        url = f"{self._ollama_url}/api/generate"
        payload = {
            "model": self._model,
            "prompt": USER_PROMPT_TEMPLATE.format(description_text=description_text),
            "system": SYSTEM_PROMPT,
            "stream": False,
            "options": {
                "temperature": 0.1,  # Low temperature for structured extraction
                "num_predict": 2048,  # Enough tokens for structured output
            },
        }

        logger.debug(f"Calling Ollama: model={self._model}, text_length={len(description_text)}")
        response = self._client.post(url, json=payload)
        response.raise_for_status()

        data = response.json()
        return data.get("response", "")

    def _parse_response(self, raw_response: str) -> dict[str, Any]:
        """Parse the LLM response into a structured dictionary.

        Attempts to extract JSON from the response, handling cases where
        the LLM may include extra text around the JSON.

        Args:
            raw_response: The raw text from the LLM.

        Returns:
            A dictionary with competencies, required_skills, experience_level,
            and key_responsibilities.

        Raises:
            JDAnalysisError: If the response cannot be parsed as valid JSON.
        """
        text = raw_response.strip()

        # Try direct JSON parse first
        try:
            parsed = json.loads(text)
            return self._validate_and_normalize(parsed)
        except json.JSONDecodeError:
            pass

        # Try to find JSON within the response (between { and })
        start_idx = text.find("{")
        end_idx = text.rfind("}")
        if start_idx != -1 and end_idx != -1 and end_idx > start_idx:
            json_candidate = text[start_idx : end_idx + 1]
            try:
                parsed = json.loads(json_candidate)
                return self._validate_and_normalize(parsed)
            except json.JSONDecodeError:
                pass

        # Try to find JSON within markdown code blocks
        if "```" in text:
            code_blocks = text.split("```")
            for block in code_blocks:
                block = block.strip()
                if block.startswith("json"):
                    block = block[4:].strip()
                if block.startswith("{"):
                    try:
                        parsed = json.loads(block)
                        return self._validate_and_normalize(parsed)
                    except json.JSONDecodeError:
                        continue

        raise JDAnalysisError(
            f"Failed to parse LLM response as JSON. Raw response: {text[:500]}"
        )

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
        """Close the HTTP client and release resources."""
        self._client.close()
        logger.info("JDAnalyzerService shut down")


class JDAnalysisError(Exception):
    """Raised when job description analysis fails."""

    def __init__(self, message: str, jd_id: str | None = None) -> None:
        self.jd_id = jd_id
        super().__init__(message)
