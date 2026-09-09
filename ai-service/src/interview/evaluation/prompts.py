"""Answer evaluation and session-summary prompts / small helpers."""

from __future__ import annotations

from typing import Any

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from ..prompts.evaluation_fewshot import EVALUATION_FEWSHOT_BLOCK
from ..question_gen import LANGUAGE_SYSTEM_INSTRUCTIONS

ANSWER_EVALUATION_SYSTEM_PROMPT = """You are an expert interview evaluator. Evaluate the candidate's answer to an interview question in the context of the job requirements.

IMPORTANT — STT noise inoculation:
The answer text was produced by automatic speech-to-text and MAY contain misspellings
or phonetic mangling of English technical terms spoken in Vietnamese or accented English.
Examples: "đốc cơ" or "dockers" → Docker; "rì-ác" / "react JS" → ReactJS; "kubơ-netis" → Kubernetes.
Use fuzzy semantic reasoning to recover the intended meaning. NEVER fail a candidate solely
because of STT spelling errors when the underlying concept is correct.
Prefer semantic correctness (explanation of the idea) over exact terminology matches.
Always treat paraphrase and correct explanation as valid even without buzzwords.

Return ONLY valid JSON with the following fields:
- "score": a numeric score from 0.0 to 10.0 (0 = completely inadequate, 10 = exceptional)
- "strengths": a list of specific strengths demonstrated in the answer (at least 1 item)
- "weaknesses": a list of specific weaknesses or gaps in the answer (at least 1 item)
- "improvement_suggestions": a list of specific, actionable suggestions for improvement (at least 1 item)
- "follow_up_suggestion": a follow-up question that would probe deeper into the topic (single string)
- "answer_summary": a 1-3 sentence summary of what the candidate said (for HR reading)
- "expected_answer_fit": one of "strong_match", "partial_match", "weak_match", "no_match"
- "semantic_match": an object with keys "matched_concepts" (list), "missing_concepts" (list), "hr_notes" (plain-language string for HR)

Your evaluation should:
- Reference specific parts of the candidate's answer
- Be fair and constructive
- Consider relevance to the job description and required competencies
- Provide actionable feedback
- When Job Description Context contains a section starting with
  "Expected answer / rubric:", treat that as the **campaign-specific** desired
  answer for scoring `expected_answer_fit` and semantic_match. Prefer that
  rubric over generic JD wording or any implied system-bank sample.

Return ONLY valid JSON. No other text or markdown formatting."""

ANSWER_EVALUATION_USER_TEMPLATE = """Evaluate this candidate's answer:

Question: {question_text}

Candidate's Answer: {answer_text}

Job Description Context (may include a campaign "Expected answer / rubric" section — score fit against that when present):
{job_description}

Relevant Competencies: {competencies}"""

SESSION_SUMMARY_SYSTEM_PROMPT = """You are an expert interview evaluator providing a comprehensive session summary. Based on all the questions asked and answers provided during the interview session, generate an overall assessment.

Return ONLY valid JSON with the following fields:
- "overall_score": a numeric score from 0.0 to 10.0 representing overall performance
- "performance_rating": one of "excellent", "good", "average", "needs improvement", "poor"
- "summary_text": a 2-4 sentence narrative summary of the candidate's performance
- "strengths": a list of overall strengths demonstrated across all answers (at least 1 item)
- "areas_for_improvement": a list of areas where the candidate should improve (at least 1 item)
- "recommendations": a list of specific recommendations for the candidate's development (at least 1 item)

The rating scale:
- "excellent": score >= 8.5
- "good": score >= 7.0
- "average": score >= 5.0
- "needs improvement": score >= 3.0
- "poor": score < 3.0

Return ONLY valid JSON. No other text or markdown formatting."""

SESSION_SUMMARY_USER_TEMPLATE = """Generate a comprehensive session summary for the following interview:

Questions and Answers:
{qa_pairs}"""

EXPECTED_FIT_VALUES = frozenset(
    {"strong_match", "partial_match", "weak_match", "no_match"}
)


def build_evaluation_system_prompt(language_preference: str) -> str:
    lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
        language_preference,
        LANGUAGE_SYSTEM_INSTRUCTIONS["en"],
    )
    return (
        f"{lang_instruction}\n\n{ANSWER_EVALUATION_SYSTEM_PROMPT}"
        f"\n\n{EVALUATION_FEWSHOT_BLOCK}"
    )


def build_summary_system_prompt(language_preference: str) -> str:
    lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
        language_preference,
        LANGUAGE_SYSTEM_INSTRUCTIONS["en"],
    )
    return f"{lang_instruction}\n\n{SESSION_SUMMARY_SYSTEM_PROMPT}"


def normalize_expected_answer_fit(raw: Any) -> str:
    if not isinstance(raw, str):
        raw = str(raw) if raw is not None else ""
    value = raw.strip().lower().replace(" ", "_").replace("-", "_")
    return value if value in EXPECTED_FIT_VALUES else ""


def parse_semantic_match(raw: Any) -> pb2.SemanticMatch:
    if not isinstance(raw, dict):
        return pb2.SemanticMatch()
    matched = raw.get("matched_concepts") or []
    missing = raw.get("missing_concepts") or []
    if not isinstance(matched, list):
        matched = []
    if not isinstance(missing, list):
        missing = []
    hr_notes = raw.get("hr_notes")
    if hr_notes is None:
        hr_notes = raw.get("notes", "")
    if not isinstance(hr_notes, str):
        hr_notes = str(hr_notes) if hr_notes else ""
    return pb2.SemanticMatch(
        matched_concepts=[str(c) for c in matched if c],
        missing_concepts=[str(c) for c in missing if c],
        hr_notes=hr_notes,
    )


def ensure_non_empty_list(items: Any, fallback: str) -> list[str]:
    if not isinstance(items, list):
        return [fallback]
    cleaned = [str(item) for item in items if item]
    return cleaned if cleaned else [fallback]
