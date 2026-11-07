"""Deterministic checks on a holistic evaluation draft (no second model).

The model proposes per-question scores, evidence quotes and coverage. This
module decides what is kept:

* every quote must be a (fuzzy) verbatim span of the candidate's words —
  invented quotes are dropped;
* a score above 0 with no surviving quote, a question the model skipped, or
  decisive evidence inside a low-confidence STT span is sent to human review;
* an unanswered question scores 0 unless valid evidence was spoken elsewhere;
* evidence spoken under another question is credited and labelled
  ("bổ sung ở câu N");
* "covered" without a valid quote is downgraded to "vague";
* the overall score is the mean of the per-question scores and the rating is
  the shared band — the model never sets either.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .models import PerQuestionDraftModel, rating_for_score, round_score
from .quote_alignment import normalize_quote, quote_found_in
from .session_prompts import TurnView

REVIEW_FLAG = "[needs_human_review]"
# Line markers carried inside SemanticMatch.hr_notes (the proto has no evidence /
# follow-up fields). The report (lib/report-model/transcript.ts) splits them out.
EVIDENCE_MARK = "[evidence]"
FOLLOW_UP_MARK = "[follow_up]"
MAX_EVIDENCE_QUOTES = 3
QUOTE_NOTE_MAX_CHARS = 140
# Unanswered and answered questions weigh the same: the question bank carries
# no per-question weight today. Change here (not in the prompt) if it ever does.
DEFAULT_QUESTION_WEIGHT = 1.0

TEXT = {
    "vi": {
        "supplemented": "Bổ sung ở câu {source}: “{quote}”",
        "no_evidence": "Điểm chưa có trích dẫn nào khớp với transcript — cần người duyệt kiểm tra.",
        "dropped_quotes": "Đã loại {count} trích dẫn không có trong transcript.",
        "missing_item": "Hệ thống chấm điểm không trả kết quả cho câu này — cần người duyệt chấm.",
        "unclear": "Nội dung then chốt nằm trong đoạn ghi âm nghe không rõ — nên nghe lại bản ghi.",
        "not_answered": "Ứng viên không trả lời câu hỏi này.",
    },
    "en": {
        "supplemented": "Supplemented in Q{source}: “{quote}”",
        "no_evidence": "No quote supporting this score was found in the transcript — needs human review.",
        "dropped_quotes": "Removed {count} quote(s) that do not appear in the transcript.",
        "missing_item": "The evaluator returned no result for this question — needs human scoring.",
        "unclear": "Decisive content sits in a low-confidence audio span — please listen to the recording.",
        "not_answered": "The candidate did not answer this question.",
    },
}


@dataclass
class VerifiedQuestion:
    view: TurnView
    draft: PerQuestionDraftModel
    score: float
    valid_quotes: list[tuple[str, int]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    review_reasons: list[str] = field(default_factory=list)

    @property
    def needs_review(self) -> bool:
        return bool(self.review_reasons)

    @property
    def detail_lines(self) -> list[str]:
        """Verified evidence quotes and the follow-up question, as marker lines."""
        lines: list[str] = []
        seen: set[str] = set()
        for quote, source in self.valid_quotes:
            key = normalize_quote(quote)
            if not key or key in seen:
                continue
            seen.add(key)
            where = f" (Q{source})" if source and source != self.view.index else ""
            lines.append(f"{EVIDENCE_MARK} {_short(quote)}{where}")
            if len(lines) >= MAX_EVIDENCE_QUOTES:
                break
        follow_up = " ".join(self.draft.follow_up_suggestion.split())
        if follow_up:
            lines.append(f"{FOLLOW_UP_MARK} {follow_up}")
        return lines


@dataclass
class VerifiedSession:
    questions: list[VerifiedQuestion]
    coverage: list[dict[str, Any]]
    overall_score: float
    performance_rating: str

    @property
    def any_review(self) -> bool:
        return any(q.needs_review for q in self.questions)


def _texts(lang: str) -> dict[str, str]:
    return TEXT.get(lang, TEXT["en"])


def _short(quote: str) -> str:
    q = " ".join(quote.split())
    return q if len(q) <= QUOTE_NOTE_MAX_CHARS else q[: QUOTE_NOTE_MAX_CHARS - 1].rstrip() + "…"


def _overlaps_unclear(quote: str, segments: list[str]) -> bool:
    needle = normalize_quote(quote)
    if not needle:
        return False
    for segment in segments:
        seg = normalize_quote(segment)
        if not seg:
            continue
        if seg in needle or needle in seg or quote_found_in(quote, [segment]):
            return True
    return False


def _coverage_score(index: int, coverage: list[dict[str, Any]]) -> float | None:
    """Fallback score from this question's coverage (covered=1, vague=0.5)."""
    items = [c for c in coverage if c["assigned_question_index"] == index]
    if not items:
        return None
    credit = sum(1.0 if c["status"] == "covered" else 0.5 if c["status"] == "vague" else 0.0 for c in items)
    return round(10.0 * credit / len(items), 2)


def verify_coverage(
    raw_items: list[Any], views: list[TurnView], status_norm: Any
) -> list[dict[str, Any]]:
    all_texts = [t for v in views for t in v.candidate_texts]
    known = {v.index for v in views}
    out: list[dict[str, Any]] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        quote = str(item.get("quote") or "").strip()
        status = status_norm(str(item.get("status") or ""))
        if quote and not quote_found_in(quote, all_texts):
            quote = ""
        if status == "covered" and not quote:
            status = "vague"
        try:
            assigned = int(item.get("assigned_question_index") or 0)
            source = int(item.get("source_question_index") or 0)
        except (TypeError, ValueError):
            assigned, source = 0, 0
        if source not in known and quote:
            source = _locate_source(quote, views) or source
        out.append(
            {
                "concept": str(item.get("concept") or "").strip(),
                "status": status,
                "quote": quote,
                "source_question_index": source,
                "assigned_question_index": assigned,
            }
        )
    return out


def _locate_source(quote: str, views: list[TurnView]) -> int:
    for view in views:
        if quote_found_in(quote, view.candidate_texts):
            return view.index
    return 0


def verify_questions(
    raw_items: list[Any],
    views: list[TurnView],
    coverage: list[dict[str, Any]],
    *,
    language: str,
) -> list[VerifiedQuestion]:
    text = _texts(language)
    drafts: dict[int, PerQuestionDraftModel] = {}
    for raw in raw_items:
        if not isinstance(raw, dict):
            continue
        draft = PerQuestionDraftModel.model_validate(raw)
        if draft.question_index in drafts:
            continue
        drafts[draft.question_index] = draft

    by_index = {v.index: v for v in views}
    out: list[VerifiedQuestion] = []
    for view in views:
        draft = drafts.get(view.index)
        missing_item = draft is None
        if draft is None:
            draft = PerQuestionDraftModel(question_index=view.index)
        result = VerifiedQuestion(view=view, draft=draft, score=0.0)

        dropped = 0
        for ev in draft.evidence:
            if not ev.quote:
                continue
            source = ev.source_question_index if ev.source_question_index in by_index else 0
            source_texts = by_index[source].candidate_texts if source else []
            if source and quote_found_in(ev.quote, source_texts):
                result.valid_quotes.append((ev.quote, source))
                continue
            located = _locate_source(ev.quote, views)
            if located:
                result.valid_quotes.append((ev.quote, located))
            else:
                dropped += 1
        # Coverage quotes already verified count as evidence for their question.
        for item in coverage:
            if item["assigned_question_index"] == view.index and item["quote"] and item["status"] == "covered":
                pair = (item["quote"], item["source_question_index"] or view.index)
                if all(normalize_quote(pair[0]) != normalize_quote(q) for q, _ in result.valid_quotes):
                    result.valid_quotes.append(pair)

        score = draft.score
        if missing_item or score is None:
            if view.answered or result.valid_quotes:
                result.review_reasons.append(text["missing_item"])
                score = _coverage_score(view.index, coverage)
            score = score if score is not None else 0.0

        elsewhere = [q for q in result.valid_quotes if q[1] != view.index]
        if not view.answered and not elsewhere:
            score = 0.0
            if not draft.answer_summary:
                draft.answer_summary = text["not_answered"]
            draft.expected_answer_fit = "no_match"
        elif score > 0 and not result.valid_quotes:
            result.review_reasons.append(text["no_evidence"])
        # "strong_match" with rubric points still missing contradicts itself.
        if draft.expected_answer_fit == "strong_match" and draft.semantic_match.missing_concepts:
            draft.expected_answer_fit = "partial_match"
        if dropped:
            result.notes.append(text["dropped_quotes"].format(count=dropped))

        for quote, source in elsewhere:
            result.notes.append(text["supplemented"].format(source=source, quote=_short(quote)))

        if any(
            _overlaps_unclear(q, by_index[src].low_confidence)
            for q, src in result.valid_quotes
            if src in by_index
        ):
            result.review_reasons.append(text["unclear"])
        if draft.needs_human_review:
            result.review_reasons.append(draft.review_reason.strip() or text["unclear"])

        # One decimal: the report stores numeric(3,1) and shows toFixed(1),
        # so the rating must be derived from the value the candidate sees.
        result.score = round_score(score)
        out.append(result)
    return out


def overall_from(questions: list[VerifiedQuestion]) -> tuple[float, str]:
    if not questions:
        return 0.0, rating_for_score(0.0)
    total_weight = DEFAULT_QUESTION_WEIGHT * len(questions)
    overall = sum(q.score * DEFAULT_QUESTION_WEIGHT for q in questions) / total_weight
    overall = round_score(overall)
    return overall, rating_for_score(overall)


_SCORE_MENTION = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:/|trên|out of)\s*10\b", re.IGNORECASE)
_STRONG_WORDS = ("excellent", "outstanding", "exceptional", "xuất sắc", "vượt trội")
_WEAK_WORDS = ("poor", "very weak", "rất yếu", "kém", "không đạt")


def summary_contradicts(summary_text: str, overall: float, rating: str) -> bool:
    """True when the narrative states a different score or the opposite band."""
    text = (summary_text or "").casefold()
    for match in _SCORE_MENTION.finditer(text):
        try:
            stated = float(match.group(1).replace(",", "."))
        except ValueError:
            continue
        if abs(stated - overall) > 0.5:
            return True
    if rating in {"poor", "needs improvement"} and any(w in text for w in _STRONG_WORDS):
        return True
    if rating in {"excellent", "good"} and any(w in text for w in _WEAK_WORDS):
        return True
    return False


def verify_session(
    parsed: dict[str, Any],
    views: list[TurnView],
    *,
    language: str,
    status_norm: Any,
) -> VerifiedSession:
    coverage = verify_coverage(list(parsed.get("coverage") or []), views, status_norm)
    questions = verify_questions(
        list(parsed.get("per_question") or []), views, coverage, language=language
    )
    overall, rating = overall_from(questions)
    return VerifiedSession(
        questions=questions,
        coverage=coverage,
        overall_score=overall,
        performance_rating=rating,
    )
