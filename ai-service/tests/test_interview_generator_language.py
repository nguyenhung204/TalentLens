"""The V1 interview-question generator must ask for the CV language (job 003 P2 round 2)."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import pytest

from cv_analysis.application.analysis_service import CVAnalysisService
from cv_analysis.config import CVAnalysisConfig
from cv_analysis.models import SkillAssessment, SkillsAnalysisResult
from cv_analysis.repository import AnalysisRepository


def _service(client: MagicMock) -> CVAnalysisService:
    return CVAnalysisService(client, AnalysisRepository(), CVAnalysisConfig())


def _skills() -> SkillsAnalysisResult:
    return SkillsAnalysisResult(
        well_evidenced=[SkillAssessment(skill_name="Python", classification="well_evidenced", evidence=[])],
        unsupported=[],
        implicit=[],
    )


def _prompt_for(language: str | None) -> str:
    client = MagicMock()
    client.generate_json.return_value = {"questions": []}
    svc = _service(client)
    args = ({"experience": ["Built ETL"]}, _skills())
    if language is None:
        svc._call_interview_generator(*args)
    else:
        svc._call_interview_generator(*args, language)
    return client.generate_json.call_args.kwargs["user_prompt"]


def test_vi_prompt_asks_for_vietnamese_questions():
    prompt = _prompt_for("vi")
    assert "in Vietnamese" in prompt and "keep technical terms" in prompt


@pytest.mark.parametrize("language", ["en", None])
def test_en_and_default_prompt_asks_for_english(language):
    prompt = _prompt_for(language)
    assert "question and follow-up in English" in prompt
    assert "Vietnamese" not in prompt
