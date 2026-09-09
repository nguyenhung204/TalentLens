"""Validated contracts exchanged by the turn-routing application service."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class OverlapHitModel(BaseModel):
    """Credit a prior question without moving the interview state machine."""

    question_index: int
    excerpt: str = ""
    confidence: float = 0.0
    evidence: str = ""
    is_explicit: bool = False

    @field_validator("excerpt", "evidence", mode="before")
    @classmethod
    def strip_excerpt(cls, value: Any) -> str:
        return str(value or "").strip()

    @field_validator("question_index", mode="before")
    @classmethod
    def coerce_index(cls, value: Any) -> int:
        try:
            return int(value)
        except (TypeError, ValueError):
            return 0

    @field_validator("confidence", mode="before")
    @classmethod
    def coerce_confidence(cls, value: Any) -> float:
        try:
            return float(value)
        except (TypeError, ValueError):
            return 0.0

    @field_validator("is_explicit", mode="before")
    @classmethod
    def coerce_explicit(cls, value: Any) -> bool:
        if isinstance(value, str):
            return value.strip().lower() in ("true", "1", "yes")
        return bool(value)


class TopicCandidateModel(BaseModel):
    """Validated follow-up evidence extracted from a candidate answer."""

    topic: str = ""
    confidence: float = 0.0
    evidence: str = ""
    is_explicit: bool = False
    source: str = "candidate_answer"
    value: str = ""

    @field_validator("topic", "evidence", "source", "value", mode="before")
    @classmethod
    def strip_str(cls, value: Any) -> str:
        return str(value or "").strip()

    @field_validator("confidence", mode="before")
    @classmethod
    def coerce_confidence(cls, value: Any) -> float:
        try:
            return float(value)
        except (TypeError, ValueError):
            return 0.0

    @field_validator("is_explicit", mode="before")
    @classmethod
    def coerce_explicit(cls, value: Any) -> bool:
        if isinstance(value, str):
            return value.strip().lower() in ("true", "1", "yes")
        return bool(value)


class RouteNextTurnResult(BaseModel):
    """Validated structured output for live HR turn routing."""

    action: Literal[
        "encourage", "clarify", "redirect", "next", "confirm", "follow_up", "meta"
    ]
    spoken_text: str = Field(min_length=1)
    reason: str = ""
    overlap_hits: list[OverlapHitModel] = Field(default_factory=list)
    follow_up: TopicCandidateModel | None = None
    concepts_covered_delta: list[str] = Field(default_factory=list)
    relevance: float = Field(default=0.0, ge=0.0, le=1.0)
    missing_concepts: list[str] = Field(default_factory=list)

    @field_validator("spoken_text")
    @classmethod
    def strip_spoken(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("spoken_text must be non-empty")
        return cleaned

    @field_validator("action", mode="before")
    @classmethod
    def normalize_action(cls, value: Any) -> str:
        if value is None:
            raise ValueError("action required")
        raw = str(value).strip().lower()
        return "next" if raw == "move_next_question" else raw
