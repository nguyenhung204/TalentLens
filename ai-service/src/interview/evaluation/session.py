"""Holistic Evidence Hunter evaluation for a full interview transcript."""

from __future__ import annotations

import logging
from typing import Any

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from cv_analysis.llm_client.prompt_safety import UNTRUSTED_DATA_NOTICE, untrusted_block

from .models import SessionSummaryModel
from .quote_alignment import align_quote_to_chapters
from ..question_gen import LANGUAGE_SYSTEM_INSTRUCTIONS

logger = logging.getLogger(__name__)

EVIDENCE_HUNTER_SYSTEM = """You are an expert interview evaluator running a SINGLE holistic pass.

Ignore question-turn boundaries. Hunt for evidence across the FULL transcript.
For every concept in the GLOBAL RUBRIC, decide covered | vague | missing and
extract an EXACT quote from the candidate (verbatim substring of their answers).
Never invent quotes. Never invent start timestamps.

Return ONLY valid JSON with:
- "overall_score": 0.0-10.0
- "performance_rating": excellent | good | average | needs improvement | poor
- "summary_text": 1-3 paragraph HR narrative
- "strengths": list of strings
- "areas_for_improvement": list of strings
- "recommendations": list of strings
- "coverage": list of objects:
  {{"concept": str, "status": "covered"|"vague"|"missing", "quote": str,
    "source_question_index": int, "assigned_question_index": int}}
- "per_question": list of objects:
  {{"question_index": int, "question_id": str, "score": 0-10,
    "answer_summary": str, "expected_answer_fit": "strong_match"|"partial_match"|"weak_match"|"no_match",
    "semantic_match": {{"matched_concepts": [], "missing_concepts": [], "hr_notes": ""}},
    "strengths": [], "weaknesses": [], "improvement_suggestions": []}}

Rules:
- assigned_question_index is the bank question the concept belongs to.
- source_question_index is where the quote was spoken (may differ — that is expected).
- covered = clear demonstration; vague = mentioned without substance; missing = no evidence.
- Derive per_question scores from coverage of that question's concepts (do not call a second model).
"""

EVIDENCE_HUNTER_USER = """Language: {language}

Job context:
{job_description}

GLOBAL RUBRIC (union of expected_concepts):
{rubric}

TRANSCRIPT (each turn has question_index):
{transcript}
"""


def _union_rubric(turns: list[Any]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for turn in turns:
        assigned = int(getattr(turn, "question_index", 0) or 0)
        concepts = list(getattr(turn, "expected_concepts", None) or [])
        extra = str(getattr(turn, "expected_answer", "") or "").strip()
        for raw in concepts:
            key = str(raw).strip()
            if not key:
                continue
            low = key.casefold()
            if low in seen:
                continue
            seen.add(low)
            out.append(f"Q{assigned}: {key}")
        if extra and extra.casefold() not in seen:
            # Keep rubric paragraph as a single assigned blob only when no concepts.
            if not concepts:
                seen.add(extra.casefold())
                snippet = extra if len(extra) < 80 else extra[:77] + "…"
                out.append(f"Q{assigned}: {snippet}")
    return out


def _format_transcript(turns: list[Any]) -> str:
    blocks: list[str] = []
    for turn in turns:
        idx = int(getattr(turn, "question_index", 0) or 0)
        q = str(getattr(turn, "question_text", "") or "").strip()
        a = str(getattr(turn, "answer_text", "") or "").strip()
        qid = str(getattr(turn, "question_id", "") or "")
        blocks.append(
            f"[Q{idx} id={qid}]\n"
            f"Q: {untrusted_block('QUESTION', q)}\n"
            f"A: {untrusted_block('CANDIDATE_ANSWER', a or '(empty)')}"
        )
    return "\n\n".join(blocks) if blocks else "(none)"


def _status_norm(raw: str) -> str:
    value = str(raw or "").strip().lower().replace("-", "_")
    if value in {"covered", "mentioned", "present", "strong"}:
        return "covered"
    if value in {"vague", "partial", "weak", "unclear"}:
        return "vague"
    return "missing"


def evaluate_session(
    llm_client: Any,
    request: pb2.SessionEvaluationRequest,
    *,
    chapters: list[dict[str, Any]] | None = None,
    language_preference: str = "en",
) -> pb2.SessionEvaluationResponse:
    lang = language_preference if language_preference in ("en", "vi") else "en"
    turns = list(request.turns or [])
    rubric = _union_rubric(turns)
    user = EVIDENCE_HUNTER_USER.format(
        language=lang,
        job_description=untrusted_block(
            "JOB_DESCRIPTION", (request.job_description_text or "").strip() or "(none)"
        ),
        rubric="\n".join(f"- {item}" for item in rubric) or "(none)",
        transcript=_format_transcript(turns),
    )
    lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
        lang, LANGUAGE_SYSTEM_INSTRUCTIONS["en"]
    )
    system = f"{lang_instruction}\n\n{EVIDENCE_HUNTER_SYSTEM}\n\n{UNTRUSTED_DATA_NOTICE}"

    parsed = llm_client.generate_json(
        system_prompt=system,
        user_prompt=user,
        temperature=0.2,
        max_tokens=2500,
    )

    if not isinstance(parsed, dict):
        parsed = {}

    summary = SessionSummaryModel.model_validate(
        {
            "overall_score": parsed.get("overall_score", 5.0),
            "performance_rating": parsed.get("performance_rating", "average"),
            "summary_text": parsed.get("summary_text", ""),
            "strengths": parsed.get("strengths") or [],
            "areas_for_improvement": parsed.get("areas_for_improvement") or [],
            "recommendations": parsed.get("recommendations") or [],
        }
    )

    chapter_list = chapters or []
    coverage_out: list[pb2.CoverageItem] = []
    for item in parsed.get("coverage") or []:
        if not isinstance(item, dict):
            continue
        quote = str(item.get("quote") or "").strip()
        start_ms, end_ms = align_quote_to_chapters(quote, chapter_list)
        coverage_out.append(
            pb2.CoverageItem(
                concept=str(item.get("concept") or "").strip(),
                status=_status_norm(str(item.get("status") or "")),
                quote=quote,
                source_question_index=int(item.get("source_question_index") or 0),
                assigned_question_index=int(item.get("assigned_question_index") or 0),
                start_ms=int(start_ms or 0),
                end_ms=int(end_ms or 0),
            )
        )

    per_out: list[pb2.PerQuestionEval] = []
    by_index = {
        int(getattr(t, "question_index", 0) or 0): t for t in turns
    }
    raw_per = parsed.get("per_question") or []
    if not raw_per:
        raw_per = [
            {
                "question_index": int(getattr(t, "question_index", 0) or 0),
                "question_id": str(getattr(t, "question_id", "") or ""),
                "score": summary.overall_score,
                "answer_summary": "",
                "expected_answer_fit": "partial_match",
                "semantic_match": {
                    "matched_concepts": [],
                    "missing_concepts": [],
                    "hr_notes": "",
                },
                "strengths": summary.strengths[:1],
                "weaknesses": summary.areas_for_improvement[:1],
                "improvement_suggestions": summary.recommendations[:1],
            }
            for t in turns
        ]
    for item in raw_per:
        if not isinstance(item, dict):
            continue
        idx = int(item.get("question_index") or 0)
        qid = str(item.get("question_id") or "")
        if not qid and idx in by_index:
            qid = str(getattr(by_index[idx], "question_id", "") or "")
        sm = item.get("semantic_match") or {}
        if not isinstance(sm, dict):
            sm = {}
        per_out.append(
            pb2.PerQuestionEval(
                question_index=idx,
                question_id=qid,
                score=float(item.get("score") or 5.0),
                answer_summary=str(item.get("answer_summary") or ""),
                expected_answer_fit=str(item.get("expected_answer_fit") or "partial_match"),
                semantic_match=pb2.SemanticMatch(
                    matched_concepts=list(sm.get("matched_concepts") or []),
                    missing_concepts=list(sm.get("missing_concepts") or []),
                    hr_notes=str(sm.get("hr_notes") or ""),
                ),
                strengths=list(item.get("strengths") or []),
                weaknesses=list(item.get("weaknesses") or []),
                improvement_suggestions=list(item.get("improvement_suggestions") or []),
            )
        )

    return pb2.SessionEvaluationResponse(
        overall_score=summary.overall_score,
        performance_rating=summary.performance_rating,
        summary_text=summary.summary_text,
        strengths=summary.strengths,
        areas_for_improvement=summary.areas_for_improvement,
        recommendations=summary.recommendations,
        coverage=coverage_out,
        per_question=per_out,
    )
