"""Prompt text and transcript rendering for the holistic session evaluation.

The model scores each question from evidence anywhere in the session; the
overall score, rating band and every quote check are computed afterwards in
``session_verify`` — the prompt never asks the model for an overall number.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from cv_analysis.llm_client.prompt_safety import untrusted_block

from ..context_budget import extract_expected_concepts
from ..prompts.evaluation_fewshot import SESSION_FEWSHOT_BLOCK

EXPECTED_ANSWER_PROMPT_MAX_CHARS = 1200
ANSWER_PROMPT_MAX_CHARS = 6000
JOB_DESCRIPTION_PROMPT_MAX_CHARS = 3000

# Narrative language. Unlike the conversational LANGUAGE_SYSTEM_INSTRUCTIONS
# ("Do not use any English"), quotes are exempt: they must stay verbatim in
# whatever language the candidate spoke, or quote verification cannot work.
EVALUATION_LANGUAGE_INSTRUCTIONS = {
    "vi": (
        "Write every narrative field (summary_text, strengths, areas_for_improvement, "
        "recommendations, answer_summary, hr_notes, weaknesses, improvement_suggestions, "
        "follow_up_suggestion, review_reason) in Vietnamese. Technical terms and rubric concept names may stay "
        "in English (e.g. Docker, REST API, idempotency). EXCEPTION: every quote must be "
        "copied VERBATIM in the candidate's original language — Vietnamese, English or "
        "mixed. Never translate or paraphrase a quote."
    ),
    "en": (
        "Write every narrative field (summary_text, strengths, areas_for_improvement, "
        "recommendations, answer_summary, hr_notes, weaknesses, improvement_suggestions, "
        "follow_up_suggestion, review_reason) in English. EXCEPTION: every quote must be copied VERBATIM in "
        "the candidate's original language — English, Vietnamese or mixed. Never "
        "translate or paraphrase a quote."
    ),
}

UNCLEAR_MARKER = {
    "vi": "[nghe không rõ: {text}]",
    "en": "[unclear audio: {text}]",
}

SESSION_EVALUATION_SYSTEM = """You are an expert, fair interview evaluator running ONE holistic pass over a whole interview.

HOW TO SCORE
- Score EVERY question listed in the transcript (one per_question item per question, same question_index).
- Use ALL evidence from the whole session: if the candidate answers part of Q1 later (in Q3, in a follow-up,
  anywhere), that evidence counts for Q1. Cite it with source_question_index = where it was spoken.
- A question marked NOT ANSWERED scores 0 unless its content is answered somewhere else in the session.
- Score 0-10 per question from the rubric (expected concepts AND expected answer): 9-10 complete and precise
  with depth; 7-8 solid with minor gaps; 5-6 partially correct; 3-4 mostly vague or shallow; 1-2 barely
  relevant; 0 no relevant content. Do NOT compute an overall score — the system does that.
- Every score above 0 needs at least one evidence quote: an EXACT, verbatim span of the candidate's own words
  from the transcript. Never invent, merge or translate quotes. Quotes that are not in the transcript are
  discarded by the system and the question is sent to human review.

FAIRNESS (Vietnamese / English)
- Judge content only. Do not penalise language choice, accent, spoken grammar, filler words or hesitation.
- Answers in Vietnamese, English, or Vietnamese with English technical terms are equally valid.
- The rubric may be written in English: match its concepts by MEANING against Vietnamese answers
  (e.g. "idempotency" = "gọi lại nhiều lần vẫn cho cùng kết quả").
- The transcript comes from speech-to-text. Misspelled or phonetically mangled technical terms
  ("đốc cơ" = Docker, "kubơ-netis" = Kubernetes) are recognition errors, never candidate errors.
- Text marked [unclear audio: ...] / [nghe không rõ: ...] was recognised with low confidence. Never lower a
  score because of recognition errors. If the decisive content of a question sits inside such a span, set
  needs_human_review = true and say why in review_reason.

DEPTH AND SPECIFICITY (per question — this is what HR reads)
- The rubric's expected answer is the authority. "expected concepts" are short hints and may be
  fragments; name matched/missing concepts by the rubric point they stand for, in short noun phrases.
- matched_concepts: ONLY rubric points the candidate actually demonstrated (backed by an evidence quote).
  missing_concepts: every rubric point NOT demonstrated, or only named without substance. If the answer is
  partial, shallow or vague, missing_concepts MUST NOT be empty; if nothing is missing, the fit is
  "strong_match" and the score is 7+.
- strengths: what exactly the candidate got right, tied to something they said (paraphrase or short quote).
- weaknesses: the exact point that is absent, wrong or vague (e.g. "does not explain that null safety is
  checked at compile time"), never a bare "lacked depth" / "could elaborate more".
- improvement_suggestions: concrete things to add or fix (a missing concept, an example, a comparison).
- follow_up_suggestion: ONE specific interviewer question that probes the biggest gap for that question
  (empty string only when the answer was complete).
- evidence: 1-3 EXACT quotes that justify the score, the best one first.

HR WRITING STYLE
- Professional, specific and evidence-based; balance strengths with areas to improve.
- Describe the answer, not the person. Avoid judgemental words ("weak candidate", "lazy", "kém cỏi").
- summary_text: 1-2 short paragraphs describing what the candidate demonstrated and where gaps remain,
  without quoting any numeric score.

Return ONLY valid JSON:
{{
  "summary_text": str,
  "strengths": [str], "areas_for_improvement": [str], "recommendations": [str],
  "coverage": [{{"concept": str, "status": "covered"|"vague"|"missing", "quote": str,
                 "source_question_index": int, "assigned_question_index": int}}],
  "per_question": [{{
    "question_index": int, "score": 0-10,
    "evidence": [{{"quote": str, "source_question_index": int}}],
    "answer_summary": str,
    "expected_answer_fit": "strong_match"|"partial_match"|"weak_match"|"no_match",
    "semantic_match": {{"matched_concepts": [str], "missing_concepts": [str], "hr_notes": str}},
    "strengths": [str], "weaknesses": [str], "improvement_suggestions": [str],
    "follow_up_suggestion": str,
    "needs_human_review": bool, "review_reason": str
  }}]
}}
coverage: one item per rubric concept; covered = clearly demonstrated (quote required), vague = mentioned
without substance, missing = no evidence. assigned_question_index = the question the concept belongs to.

{fewshot}
"""

SESSION_EVALUATION_USER = """Session language: {language}

Job context:
{job_description}

RUBRIC (per question):
{rubric}

TRANSCRIPT (conversation order inside each question):
{transcript}
"""

SUMMARY_WRITER_SYSTEM = """You write the HR summary of an interview that has ALREADY been scored.
The scores below are final and computed by the system. Your narrative must agree with them:
do not call a performance strong when the overall rating is weak, or the reverse, and do not state any
different number. Be professional, specific, evidence-based and balanced; avoid judgemental words.

Return ONLY valid JSON: {"summary_text": str, "strengths": [str], "areas_for_improvement": [str], "recommendations": [str]}
"""

SUMMARY_WRITER_USER = """Overall score: {overall:.1f}/10 ({rating})

Per-question results:
{lines}
"""


@dataclass
class TurnView:
    """One question as the evaluator sees it (built from a proto turn)."""

    index: int
    question_id: str
    question_text: str
    answer_text: str
    expected_concepts: list[str]
    expected_answer: str
    exchanges: list[tuple[str, str, str]] = field(default_factory=list)
    low_confidence: list[str] = field(default_factory=list)
    corrected: bool = False

    @property
    def candidate_texts(self) -> list[str]:
        texts = [self.answer_text]
        texts.extend(answer for _, _, answer in self.exchanges)
        return [t for t in texts if t and t.strip()]

    @property
    def answered(self) -> bool:
        return bool(self.candidate_texts)


def turn_views(turns: list[Any]) -> list[TurnView]:
    """Proto turns → views, sorted by question index, one per index."""
    views: dict[int, TurnView] = {}
    for turn in turns:
        idx = int(getattr(turn, "question_index", 0) or 0)
        exchanges = [
            (
                str(getattr(ex, "kind", "") or "").strip() or "main",
                str(getattr(ex, "prompt", "") or "").strip(),
                str(getattr(ex, "answer", "") or "").strip(),
            )
            for ex in (getattr(turn, "exchanges", None) or [])
        ]
        view = TurnView(
            index=idx,
            question_id=str(getattr(turn, "question_id", "") or ""),
            question_text=str(getattr(turn, "question_text", "") or "").strip(),
            answer_text=str(getattr(turn, "answer_text", "") or "").strip(),
            expected_concepts=[
                str(c).strip()
                for c in (getattr(turn, "expected_concepts", None) or [])
                if str(c).strip()
            ],
            expected_answer=str(getattr(turn, "expected_answer", "") or "").strip(),
            exchanges=exchanges,
            low_confidence=[
                str(s).strip()
                for s in (getattr(turn, "low_confidence_segments", None) or [])
                if str(s).strip()
            ],
            corrected=bool(getattr(turn, "answer_corrected", False)),
        )
        if not view.expected_concepts and view.expected_answer:
            # Rubric hints were never stored (or came out empty): derive them
            # from the expected answer so the evaluator always has a checklist.
            view.expected_concepts = extract_expected_concepts(view.expected_answer)
        if idx in views:
            # Duplicate index: keep the richer one (a caller bug, not fatal).
            if len(view.answer_text) <= len(views[idx].answer_text):
                continue
        views[idx] = view
    return [views[k] for k in sorted(views)]


def format_rubric(views: list[TurnView]) -> str:
    lines: list[str] = []
    for view in views:
        parts: list[str] = []
        if view.expected_concepts:
            parts.append("expected concepts: " + "; ".join(view.expected_concepts))
        if view.expected_answer:
            expected = view.expected_answer[:EXPECTED_ANSWER_PROMPT_MAX_CHARS]
            parts.append("expected answer: " + " ".join(expected.split()))
        if not parts:
            parts.append("no rubric — judge relevance and depth against the question and job context")
        lines.append(f"- Q{view.index}: " + " | ".join(parts))
    return "\n".join(lines) or "(none)"


_WS = re.compile(r"\s+")


def _norm(text: str) -> str:
    return _WS.sub(" ", (text or "").casefold()).strip()


def dialogue_matches_answer(view: TurnView) -> bool:
    """True when the live exchanges still spell out the stored answer text.

    Offline STT or an HR correction replaces ``answer_text`` after the live
    turns were captured; then the per-exchange replies are stale and the final
    transcript is shown as one block with the prompts listed for context.
    """
    if not view.exchanges:
        return False
    joined = _norm(" ".join(answer for _, _, answer in view.exchanges if answer))
    return bool(joined) and joined == _norm(view.answer_text)


def mark_unclear(text: str, segments: list[str], language: str) -> tuple[str, list[str]]:
    """Wrap low-confidence spans in ``text``; return (text, segments not found)."""
    template = UNCLEAR_MARKER.get(language, UNCLEAR_MARKER["en"])
    missing: list[str] = []
    out = text
    for segment in segments:
        pattern = re.compile(
            r"\s+".join(re.escape(word) for word in segment.split()), re.IGNORECASE
        )
        match = pattern.search(out)
        if not match:
            missing.append(segment)
            continue
        out = out[: match.start()] + template.format(text=match.group(0)) + out[match.end():]
    return out, missing


def format_transcript(views: list[TurnView], language: str) -> str:
    blocks: list[str] = []
    for view in views:
        lines = [f"[Q{view.index}]", f"Main question: {untrusted_block('QUESTION', view.question_text)}"]
        unclear_left = list(view.low_confidence)
        if not view.answered:
            lines.append("Candidate: (NOT ANSWERED — no reply recorded for this question)")
        elif dialogue_matches_answer(view):
            for kind, prompt, answer in view.exchanges:
                if prompt and kind != "main":
                    label = "excerpt credited from another question" if kind == "carried_over" else kind
                    lines.append(f"Interviewer ({label}): {untrusted_block('QUESTION', prompt)}")
                if answer:
                    shown, unclear_left = mark_unclear(answer, unclear_left, language)
                    lines.append(f"Candidate: {untrusted_block('CANDIDATE_ANSWER', shown)}")
        else:
            prompts = [
                f"({kind}) {prompt}" for kind, prompt, _ in view.exchanges if prompt and kind != "main"
            ]
            if prompts:
                lines.append(
                    "Interviewer prompts during this question, in order: "
                    + untrusted_block("QUESTION", " / ".join(prompts))
                )
            source = "HR-corrected transcript" if view.corrected else "final transcript"
            shown, unclear_left = mark_unclear(
                view.answer_text[:ANSWER_PROMPT_MAX_CHARS], unclear_left, language
            )
            lines.append(
                f"Candidate (all replies for this question, {source}): "
                + untrusted_block("CANDIDATE_ANSWER", shown)
            )
        if unclear_left:
            lines.append(
                "Low-confidence speech spans (could not be located in the text): "
                + untrusted_block("CANDIDATE_ANSWER", " / ".join(unclear_left))
            )
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks) if blocks else "(none)"


def build_session_prompts(
    views: list[TurnView],
    *,
    job_description: str,
    language: str,
    language_instruction: str,
    untrusted_notice: str,
) -> tuple[str, str]:
    system = (
        f"{language_instruction}\n\n"
        f"{SESSION_EVALUATION_SYSTEM.format(fewshot=SESSION_FEWSHOT_BLOCK)}\n\n"
        f"{untrusted_notice}"
    )
    user = SESSION_EVALUATION_USER.format(
        language=language,
        job_description=untrusted_block(
            "JOB_DESCRIPTION",
            (job_description or "").strip()[:JOB_DESCRIPTION_PROMPT_MAX_CHARS] or "(none)",
        ),
        rubric=format_rubric(views),
        transcript=format_transcript(views, language),
    )
    return system, user


def build_summary_writer_prompts(
    *,
    overall: float,
    rating: str,
    per_question: list[tuple[int, str, float, str]],
    language_instruction: str,
    untrusted_notice: str,
) -> tuple[str, str]:
    lines = "\n".join(
        f"- Q{idx} ({score:.1f}/10): {untrusted_block('QUESTION', question)} — "
        f"{untrusted_block('ANSWER_SUMMARY', summary or '(no summary)')}"
        for idx, question, score, summary in per_question
    )
    system = f"{language_instruction}\n\n{SUMMARY_WRITER_SYSTEM}\n\n{untrusted_notice}"
    user = SUMMARY_WRITER_USER.format(overall=overall, rating=rating, lines=lines or "(none)")
    return system, user
