"""Pydantic contracts and PII-safe helpers for interview evaluation."""

from __future__ import annotations

import re
import math
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

ExpectedAnswerFit = Literal["strong_match", "partial_match", "weak_match", "no_match"]
PerformanceRating = Literal[
    "excellent", "good", "average", "needs improvement", "poor"
]


class SemanticMatchModel(BaseModel):
    matched_concepts: list[str] = Field(default_factory=list)
    missing_concepts: list[str] = Field(default_factory=list)
    hr_notes: str = ""

    @field_validator("hr_notes", mode="before")
    @classmethod
    def coerce_notes(cls, v: Any) -> str:
        return _as_str(v)

    @field_validator("matched_concepts", "missing_concepts", mode="before")
    @classmethod
    def coerce_concepts(cls, v: Any) -> list[str]:
        return _as_str_list(v)

    @model_validator(mode="before")
    @classmethod
    def accept_legacy_notes(cls, data: Any) -> Any:
        """Map the legacy ``notes`` key onto ``hr_notes``.

        Pydantic defaults to ``extra="ignore"``, so an LLM (or stored payload)
        using the old ``notes`` key had it dropped here, silently, before
        ``evaluation_ops.parse_semantic_match`` could apply its fallback. HR
        lost the note with no error anywhere.
        """
        if isinstance(data, dict) and not data.get("hr_notes") and data.get("notes"):
            return {**data, "hr_notes": data["notes"]}
        return data


class EvaluationResultModel(BaseModel):
    score: float = 5.0
    strengths: list[str] = Field(default_factory=list)
    weaknesses: list[str] = Field(default_factory=list)
    improvement_suggestions: list[str] = Field(default_factory=list)
    follow_up_suggestion: str = ""
    answer_summary: str = ""
    expected_answer_fit: ExpectedAnswerFit = "partial_match"
    semantic_match: SemanticMatchModel = Field(default_factory=SemanticMatchModel)
    critic_passed: bool = True
    critic_notes: str = ""
    needs_human_review: bool = False

    @field_validator(
        "follow_up_suggestion", "answer_summary", "critic_notes", mode="before"
    )
    @classmethod
    def coerce_text_fields(cls, v: Any) -> str:
        return _as_str(v)

    @field_validator(
        "strengths", "weaknesses", "improvement_suggestions", mode="before"
    )
    @classmethod
    def coerce_list_fields(cls, v: Any) -> list[str]:
        return _as_str_list(v)

    @field_validator("score", mode="before")
    @classmethod
    def clamp_score(cls, v: Any) -> float:
        try:
            score = float(v)
        except (TypeError, ValueError):
            score = 5.0
        if not math.isfinite(score):
            score = 5.0
        return max(0.0, min(10.0, score))

    @field_validator("expected_answer_fit", mode="before")
    @classmethod
    def normalize_fit(cls, v: Any) -> str:
        raw = str(v or "partial_match").strip().lower().replace("-", "_").replace(" ", "_")
        aliases = {
            "strong": "strong_match",
            "partial": "partial_match",
            "weak": "weak_match",
            "none": "no_match",
            "no": "no_match",
        }
        raw = aliases.get(raw, raw)
        if raw not in {"strong_match", "partial_match", "weak_match", "no_match"}:
            return "partial_match"
        return raw


class SessionSummaryModel(BaseModel):
    overall_score: float = 5.0
    performance_rating: PerformanceRating = "average"
    summary_text: str = ""
    strengths: list[str] = Field(default_factory=list)
    areas_for_improvement: list[str] = Field(default_factory=list)
    recommendations: list[str] = Field(default_factory=list)
    critic_passed: bool = True
    critic_notes: str = ""
    needs_human_review: bool = False

    @field_validator("summary_text", "critic_notes", mode="before")
    @classmethod
    def coerce_text_fields(cls, v: Any) -> str:
        return _as_str(v)

    @field_validator(
        "strengths", "areas_for_improvement", "recommendations", mode="before"
    )
    @classmethod
    def coerce_list_fields(cls, v: Any) -> list[str]:
        return _as_str_list(v)

    @field_validator("overall_score", mode="before")
    @classmethod
    def clamp_overall(cls, v: Any) -> float:
        try:
            score = float(v)
        except (TypeError, ValueError):
            score = 5.0
        return max(0.0, min(10.0, score))

    @model_validator(mode="before")
    @classmethod
    def derive_rating_when_invalid(cls, data: Any) -> Any:
        """Heal an off-spec performance_rating instead of failing the summary.

        ``performance_rating`` is a Literal, so an LLM answering "very good"
        used to raise ValidationError out of run_summary_loop. Nothing caught
        it — generate_session_summary only handles LLMClientError — so the
        Temporal activity failed, retried the same bad input three times, and
        the workflow lost the whole session summary.

        Thresholds mirror evaluation_ops.SESSION_SUMMARY_SYSTEM_PROMPT so the
        prompt contract and the parser cannot drift apart.
        """
        if not isinstance(data, dict):
            return data

        raw = str(data.get("performance_rating") or "").strip().lower()
        raw = {
            "needs_improvement": "needs improvement",
            "needs-improvement": "needs improvement",
        }.get(raw, raw)
        if raw in {"excellent", "good", "average", "needs improvement", "poor"}:
            return {**data, "performance_rating": raw}

        try:
            score = float(data.get("overall_score", 5.0))
        except (TypeError, ValueError):
            score = 5.0
        return {**data, "performance_rating": rating_for_score(score)}


# Rating bands (shared by the summary prompt, the parser and the holistic
# formula so the label can never disagree with the number).
RATING_BANDS: tuple[tuple[float, str], ...] = (
    (8.5, "excellent"),
    (7.0, "good"),
    (5.0, "average"),
    (3.0, "needs improvement"),
)


def round_score(score: float) -> float:
    """One decimal, half away from zero (as Postgres numeric(3,1) and JS
    toFixed(1) show it), so a rating is always picked from the shown value."""
    return float(Decimal(str(float(score))).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def rating_for_score(score: float) -> str:
    """Map a 0-10 score onto the five performance ratings."""
    for floor, label in RATING_BANDS:
        if score >= floor:
            return label
    return "poor"


def clamp_score(value: Any) -> float | None:
    """0-10 score, or None when the value is missing / not a finite number.

    0 stays 0: callers must not ``or`` a default onto a falsy score.
    """
    if value is None or isinstance(value, bool):
        return None
    try:
        score = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(score):
        return None
    return max(0.0, min(10.0, score))


class EvidenceModel(BaseModel):
    quote: str = ""
    source_question_index: int = 0

    @field_validator("quote", mode="before")
    @classmethod
    def coerce_quote(cls, v: Any) -> str:
        return _as_str(v).strip()

    @field_validator("source_question_index", mode="before")
    @classmethod
    def coerce_index(cls, v: Any) -> int:
        return _as_int(v)


class PerQuestionDraftModel(BaseModel):
    """One holistic per-question item exactly as the model returned it."""

    question_index: int = 0
    score: float | None = None
    evidence: list[EvidenceModel] = Field(default_factory=list)
    answer_summary: str = ""
    expected_answer_fit: ExpectedAnswerFit = "partial_match"
    semantic_match: SemanticMatchModel = Field(default_factory=SemanticMatchModel)
    strengths: list[str] = Field(default_factory=list)
    weaknesses: list[str] = Field(default_factory=list)
    improvement_suggestions: list[str] = Field(default_factory=list)
    follow_up_suggestion: str = ""
    needs_human_review: bool = False
    review_reason: str = ""

    @field_validator("question_index", mode="before")
    @classmethod
    def coerce_index(cls, v: Any) -> int:
        return _as_int(v)

    @field_validator("score", mode="before")
    @classmethod
    def coerce_score(cls, v: Any) -> float | None:
        return clamp_score(v)

    @field_validator("evidence", mode="before")
    @classmethod
    def coerce_evidence(cls, v: Any) -> list[Any]:
        if v is None:
            return []
        if not isinstance(v, list):
            v = [v]
        out: list[Any] = []
        for item in v:
            if isinstance(item, str):
                out.append({"quote": item})
            elif isinstance(item, dict):
                out.append(item)
        return out

    @field_validator("answer_summary", "review_reason", "follow_up_suggestion", mode="before")
    @classmethod
    def coerce_text_fields(cls, v: Any) -> str:
        return _as_str(v)

    @field_validator(
        "strengths", "weaknesses", "improvement_suggestions", mode="before"
    )
    @classmethod
    def coerce_list_fields(cls, v: Any) -> list[str]:
        return _as_str_list(v)

    @field_validator("expected_answer_fit", mode="before")
    @classmethod
    def normalize_fit(cls, v: Any) -> str:
        return EvaluationResultModel.normalize_fit(v)

    @field_validator("needs_human_review", mode="before")
    @classmethod
    def coerce_review(cls, v: Any) -> bool:
        if isinstance(v, str):
            return v.strip().lower() in {"true", "yes", "1"}
        return bool(v)

    @field_validator("semantic_match", mode="before")
    @classmethod
    def coerce_semantic(cls, v: Any) -> Any:
        return v if isinstance(v, dict) else {}


def _as_int(v: Any) -> int:
    if isinstance(v, bool):
        return 0
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return 0


def _as_str(v: Any) -> str:
    """Coerce an LLM value to str, mapping JSON null to empty.

    LLMs routinely emit ``null`` for a string field they have nothing to say
    about. Pydantic rejects None for a bare ``str``, and neither
    evaluate_answer nor generate_session_summary treats that as recoverable —
    it surfaces as LLMServiceError and the answer or summary is lost.
    """
    return "" if v is None else str(v)


def _as_str_list(v: Any) -> list[str]:
    """Coerce an LLM value to list[str], tolerating null and bare scalars."""
    if v is None:
        return []
    if not isinstance(v, list):
        v = [v]
    return [_as_str(item) for item in v]


_WS = re.compile(r"\s+")


def _norm(text: str) -> str:
    return _WS.sub(" ", (text or "").casefold()).strip()


def sanitize_critic_notes(notes: str, answer_text: str, *, max_chars: int = 500) -> str:
    """Truncate and programmatically redact substrings overlapping the answer."""
    cleaned = _WS.sub(" ", (notes or "").strip())
    if not cleaned:
        return ""
    answer = _WS.sub(" ", (answer_text or "").strip())
    if len(answer) >= 20:
        # Redact any case-insensitive contiguous span from answer (>=20 chars)
        lower_notes = cleaned.casefold()
        lower_answer = answer.casefold()
        i = 0
        while i + 20 <= len(lower_answer):
            # Grow maximal match from i
            best = ""
            for j in range(20, len(lower_answer) - i + 1):
                span = lower_answer[i : i + j]
                if span in lower_notes:
                    best = span
                else:
                    break
            if best:
                # Locate in original cleaned with casefold scan
                idx = lower_notes.find(best)
                if idx >= 0:
                    cleaned = cleaned[:idx] + "[redacted]" + cleaned[idx + len(best) :]
                    lower_notes = cleaned.casefold()
                i += len(best)
            else:
                i += 1
    cleaned = _WS.sub(" ", cleaned).strip()
    if len(cleaned) > max_chars:
        cleaned = cleaned[: max_chars - 1].rstrip() + "…"
    return cleaned
