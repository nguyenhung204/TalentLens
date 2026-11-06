"""JD match prompts must instruct Vietnamese for recruiter-facing narrative fields."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.analyzers.jd_match_analyzer import JDMatchAnalyzerService


def _svc() -> JDMatchAnalyzerService:
    return JDMatchAnalyzerService(llm_client=None)  # type: ignore[arg-type]


def test_system_prompt_vi_requires_vietnamese_narrative_fields():
    prompt = _svc()._build_system_prompt("vi")
    assert "Vietnamese" in prompt
    assert "improvements.title" in prompt
    assert "suggested_change" in prompt
    assert "summary_verdict" in prompt
    assert "Do NOT leave those fields in English" in prompt
    assert "verbatim CV quote" in prompt.lower() or "CV's original" in prompt


def test_system_prompt_en_stays_english():
    prompt = _svc()._build_system_prompt("en")
    assert "English" in prompt
    assert "Generate ALL output in English" in prompt or "professional recruiter" in prompt
    assert "Do NOT leave those fields in English" not in prompt


def test_user_prompt_vi_repeats_language_reminder():
    prompt = _svc()._build_jd_prompt(
        cv_summary="CV",
        jd_text="JD needs Express and GCP",
        jd_reqs={"required_skills": ["Express"], "nice_to_have_skills": [], "key_responsibilities": []},
        expected_level="Mid-level",
        rag_context="",
        language="vi",
    )
    assert "RESPONSE LANGUAGE: Vietnamese" in prompt
    assert "Verbatim CV quotes stay unchanged" in prompt


def test_system_prompt_distinguishes_missing_vs_thin():
    prompt = _svc()._build_system_prompt("en")
    assert "missing_critical" in prompt
    assert "thin" in prompt
    assert "Total absence" in prompt or "Total absence ≠ thin" in prompt
    schema = _svc()._get_response_schema()
    assert "matched|thin|missing_critical|missing_nice_to_have" in schema
    assert "Missing from CV entirely" in schema


def test_system_prompt_has_score_anchors_in_both_languages():
    for lang in ("vi", "en"):
        prompt = _svc()._build_system_prompt(lang)
        assert "12. Score anchors" in prompt
        assert "skills_score = 100 x (matched + 0.5 x thin)" in prompt
        assert "overall_score never above the mean" in prompt
