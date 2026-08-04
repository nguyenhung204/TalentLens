"""Context engineering helpers for live interview LLM prompts.

No LLM calls on the hot path: trim, keyword extract, heuristic summary,
spoken-text clamp, and duplicate-question overlap detection.
"""

from __future__ import annotations

import logging
import os
import re
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Sequence

logger = logging.getLogger(__name__)

DEFAULT_RECENT_TURNS = 5
DEFAULT_MAX_SPOKEN_WORDS = 30
DEFAULT_OVERLAP_THRESHOLD = 0.42
DUPLICATE_ACCEPTED_ALERT_RATIO = 0.15
DUPLICATE_ALERT_WINDOW_SEC = 3600
DUPLICATE_AUTO_ROLLBACK_SEC = 7200

_SENTENCE_END = re.compile(r"(?<=[.!?…。？！])\s+")
_WORD_RE = re.compile(r"[A-Za-z0-9À-ỹ_#+./-]+", re.UNICODE)
_TECH_TOKEN = re.compile(
    r"\b(?:[A-Z][a-zA-Z0-9+#.]{1,}|[a-z]+(?:\.js|\.net)|"
    r"kubernetes|docker|react|angular|vue|python|java|golang|typescript|"
    r"postgresql|mysql|redis|kafka|grpc|aws|gcp|azure|microservices?|"
    r"ci/?cd|devops|llm|rag|fastapi|nestjs|temporal)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class TurnLike:
    role: str
    text: str


def _as_turns(turns: Sequence[Any]) -> list[TurnLike]:
    out: list[TurnLike] = []
    for t in turns:
        if isinstance(t, TurnLike):
            out.append(t)
            continue
        if isinstance(t, Mapping):
            role = str(t.get("role") or "unknown")
            text = str(t.get("text") or "")
        else:
            role = str(getattr(t, "role", None) or "unknown")
            text = str(getattr(t, "text", None) or "")
        text = text.strip()
        if text:
            out.append(TurnLike(role=role.strip() or "unknown", text=text))
    return out


def trim_recent_turns(
    turns: Sequence[Any],
    n: int = DEFAULT_RECENT_TURNS,
) -> list[TurnLike]:
    """Keep only the last n non-empty turns."""
    items = _as_turns(turns)
    if n <= 0:
        return []
    return items[-n:]


def _tokens(text: str) -> set[str]:
    return {m.group(0).lower() for m in _WORD_RE.finditer(text or "") if len(m.group(0)) > 1}


def _trigrams(text: str) -> set[str]:
    toks = [m.group(0).lower() for m in _WORD_RE.finditer(text or "") if len(m.group(0)) > 1]
    if len(toks) < 3:
        return set(toks)
    return {" ".join(toks[i : i + 3]) for i in range(len(toks) - 2)}


def overlap_score(a: str, b: str) -> float:
    """Lexical/trigram Jaccard-style overlap in [0, 1]."""
    ta, tb = _tokens(a), _tokens(b)
    if not ta or not tb:
        return 0.0
    token_j = len(ta & tb) / len(ta | tb)
    ga, gb = _trigrams(a), _trigrams(b)
    if ga and gb:
        tri_j = len(ga & gb) / len(ga | gb)
        return 0.55 * token_j + 0.45 * tri_j
    return token_j


def question_overlap_against_history(
    question_text: str,
    *,
    recent_turns: Sequence[Any],
    compressed_summary: str = "",
) -> float:
    """Max overlap of a candidate question vs interviewer turns + summary."""
    q = (question_text or "").strip()
    if not q:
        return 0.0
    scores: list[float] = []
    if compressed_summary.strip():
        scores.append(overlap_score(q, compressed_summary))
    for turn in _as_turns(recent_turns):
        if turn.role in ("assistant", "interviewer", "ai", "system"):
            scores.append(overlap_score(q, turn.text))
    return max(scores) if scores else 0.0


def is_duplicate_question(
    question_text: str,
    *,
    recent_turns: Sequence[Any],
    compressed_summary: str = "",
    threshold: float | None = None,
) -> bool:
    if threshold is None:
        try:
            threshold = float(os.getenv("DUPLICATE_QUESTION_OVERLAP_THRESHOLD", str(DEFAULT_OVERLAP_THRESHOLD)))
        except ValueError:
            threshold = DEFAULT_OVERLAP_THRESHOLD
    return question_overlap_against_history(
        question_text,
        recent_turns=recent_turns,
        compressed_summary=compressed_summary,
    ) >= threshold


def merge_compressed_summary(
    old_summary: str,
    dropped_turns: Sequence[Any],
    *,
    max_chars: int = 280,
) -> str:
    """Heuristic 1–2 sentence rolling summary from dropped turns (no LLM)."""
    topics: list[str] = []
    for turn in _as_turns(dropped_turns):
        snippet = turn.text.strip()
        if len(snippet) > 80:
            snippet = snippet[:77] + "…"
        label = "Q" if turn.role in ("assistant", "interviewer", "ai") else "A"
        topics.append(f"{label}: {snippet}")
    if not topics:
        return (old_summary or "").strip()[:max_chars]
    new_bit = " | ".join(topics[-4:])
    merged = " ".join(x for x in [(old_summary or "").strip(), new_bit] if x)
    if len(merged) > max_chars:
        merged = merged[-max_chars:]
        # Prefer starting at a word boundary
        sp = merged.find(" ")
        if 0 < sp < 40:
            merged = merged[sp + 1 :]
    return merged.strip()


def build_keyword_context(
    jd_text: str = "",
    cv_structured: Mapping[str, Any] | None = None,
    *,
    max_keywords: int = 40,
) -> str:
    """Extract skill/tech/role keywords — not full CV/JD prose."""
    found: list[str] = []
    seen: set[str] = set()

    def add(token: str) -> None:
        t = (token or "").strip()
        if not t:
            return
        key = t.lower()
        if key in seen:
            return
        seen.add(key)
        found.append(t)

    for m in _TECH_TOKEN.finditer(jd_text or ""):
        add(m.group(0))

    # Role-ish: first line / title cues
    for line in (jd_text or "").splitlines()[:5]:
        if re.search(r"(?i)\b(engineer|developer|manager|analyst|architect|lead)\b", line):
            for w in _WORD_RE.findall(line)[:8]:
                if len(w) > 2:
                    add(w)

    cv = cv_structured or {}
    for key in ("skills", "competencies", "technologies", "tools"):
        raw = cv.get(key)
        if isinstance(raw, (list, tuple)):
            for item in raw[:30]:
                add(str(item))
        elif isinstance(raw, str):
            for part in re.split(r"[,;/|]", raw):
                add(part)

    for key in ("experience", "education", "titles"):
        raw = cv.get(key)
        if isinstance(raw, (list, tuple)):
            for item in raw[:5]:
                text = str(item)
                for m in _TECH_TOKEN.finditer(text):
                    add(m.group(0))
                # short title fragment
                head = text.split(",")[0].strip()
                if 3 < len(head) < 60:
                    add(head)

    if not found and (jd_text or "").strip():
        # Fallback: first ~12 content words from JD
        for w in list(_tokens(jd_text))[:12]:
            add(w)

    return ", ".join(found[:max_keywords]) if found else "(not specified)"


def keywords_from_cv_json(cv_json: str) -> str:
    """Build keyword string from raw structured CV JSON text."""
    import json

    text = (cv_json or "").strip()
    if not text:
        return "(not specified)"
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return build_keyword_context(jd_text=text[:500], cv_structured=None)
    if isinstance(data, dict):
        return build_keyword_context(cv_structured=data)
    return "(not specified)"


def clamp_spoken_text(text: str, max_words: int = DEFAULT_MAX_SPOKEN_WORDS) -> str:
    """Clamp to <= max_words preferring sentence boundaries (VI/EN)."""
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return cleaned
    words = cleaned.split()
    if len(words) <= max_words:
        return cleaned

    # Prefer longest prefix that ends on sentence boundary under max_words
    sentences = _SENTENCE_END.split(cleaned)
    built: list[str] = []
    count = 0
    for sent in sentences:
        s = sent.strip()
        if not s:
            continue
        sw = s.split()
        if count + len(sw) <= max_words:
            built.append(s)
            count += len(sw)
        else:
            break
    if built:
        return " ".join(built)

    # Single long sentence: hard trim at word boundary
    trimmed = " ".join(words[:max_words]).rstrip(" ,;")
    return trimmed + "…"


def enforce_single_question(text: str) -> str:
    """Keep one main trailing interrogative; preserve early '?' in short quotes.

    Double-barreled turns drop earlier bare questions. Bridging that echoes a
    candidate quote like \"Hả?\" is kept when it contains quote marks.
    Fullwidth `？` / `！` are normalized to ASCII before counting.
    """
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return cleaned
    cleaned = cleaned.replace("？", "?").replace("！", "!")
    if cleaned.count("?") < 2:
        return cleaned

    last = cleaned.rfind("?")
    head = cleaned[:last]
    prev_q = head.rfind("?")
    if prev_q < 0:
        return cleaned[: last + 1].strip()

    lead = cleaned[: prev_q + 1].strip()
    tail = cleaned[prev_q + 1 : last + 1].strip()
    quoted = bool(re.search(r"[\"'“”‘’«»]", lead))
    # Short quoted / non-question acknowledge may keep an early '?'
    if quoted or (not lead.endswith("?") and len(lead.split()) <= 12):
        return f"{lead} {tail}".strip()
    # Bare earlier question → keep only the final interrogative clause
    return tail


_COMMA_OUTSIDE_PARENS = re.compile(r",\s*(?![^()]*\))")
_BULLET_PREFIX = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+")
_MD_EMPHASIS = re.compile(r"[*_`]{1,3}")
_PAREN_ALIAS = re.compile(r"^(?P<main>.+?)\s*\((?P<alias>[^()]{2,24})\)\s*$")
_CONCEPT_STOP = frozenset(
    {
        "and",
        "or",
        "e.g",
        "e.g.",
        "eg",
        "ví",
        "dụ",
        "ví dụ",
        "vd",
        "v.d",
        "v.d.",
        "như",
        "the",
        "a",
        "an",
        "of",
        "to",
        "for",
        "with",
        "dùng",
        "dung",
        "sử",
        "dụng",
    }
)


def extract_expected_concepts(
    expected_answer: str,
    *,
    max_concepts: int = 8,
) -> list[str]:
    """Phrase-first rubric → short concept list (no LLM, hot-path safe)."""
    raw = (expected_answer or "").strip()
    if not raw:
        return []

    text = _MD_EMPHASIS.sub("", raw)
    text = text.replace("\r\n", "\n").replace("\r", "\n")

    lines = [ln.strip() for ln in text.split("\n") if ln.strip()]
    blocks: list[str] = []
    for line in lines:
        blocks.append(_BULLET_PREFIX.sub("", line).strip())
    if not blocks:
        blocks = [text]

    out: list[str] = []
    seen: set[str] = set()

    def push(concept: str) -> None:
        nonlocal out
        if len(out) >= max_concepts:
            return
        c = re.sub(r"\s+", " ", (concept or "").strip(" \t.-;:"))
        if len(c) < 2 or len(c) > 40:
            return
        if re.fullmatch(r"[\W_]+", c):
            return
        key = c.casefold()
        if key in seen or key in _CONCEPT_STOP:
            return
        # Drop single glue tokens
        if len(c.split()) == 1 and key.rstrip(".") in _CONCEPT_STOP:
            return
        seen.add(key)
        out.append(c)

    for block in blocks:
        # First split on ; and |
        semi_parts: list[str] = []
        for part in re.split(r"[;|]", block):
            part = part.strip()
            if part:
                semi_parts.append(part)
        if not semi_parts:
            continue
        for part in semi_parts:
            for segment in _COMMA_OUTSIDE_PARENS.split(part):
                segment = segment.strip()
                if not segment:
                    continue
                m = _PAREN_ALIAS.match(segment)
                if m:
                    push(m.group("main"))
                    push(m.group("alias"))
                else:
                    # Strip trailing paren content if complex, keep outer phrase
                    stripped = re.sub(r"\s*\([^()]*\)\s*", " ", segment).strip()
                    push(stripped if stripped else segment)
                if len(out) >= max_concepts:
                    return out

    return out


_PROPER_NOUN_RE = re.compile(
    r"\b(?:[A-ZÀ-Ỹ][\wÀ-ỹ']*"
    r"(?:\s+(?:(?:of|and|the|de|da|van|von)\s+)?[A-ZÀ-Ỹ][\wÀ-ỹ']*)+)\b"
)
_GENERIC_PROBE_EN = "Could you tell me a bit more about that?"
_GENERIC_PROBE_VI = "Bạn có thể chia sẻ thêm một chút được không?"
_COMMON_SPOKEN_ALLOW = frozenset(
    {
        "what",
        "why",
        "how",
        "when",
        "where",
        "which",
        "could",
        "would",
        "please",
        "tell",
        "about",
        "yourself",
        "your",
        "studies",
        "study",
        "university",
        "college",
        "software",
        "engineering",
        "application",
        "applications",
        "project",
        "projects",
        "experience",
        "career",
        "role",
        "team",
        "company",
        "talentlens",
        "proctor",
    }
)


def _allowlist_tokens(*blobs: str) -> set[str]:
    tokens: set[str] = set()
    for blob in blobs:
        for m in _WORD_RE.finditer(blob or ""):
            t = m.group(0).casefold()
            if len(t) > 1:
                tokens.add(t)
        # Also keep multi-word phrases lowercased for substring checks
        folded = re.sub(r"\s+", " ", (blob or "").strip()).casefold()
        if folded:
            tokens.add(folded)
    return tokens


def _noun_is_allowlisted(span_fold: str, allow: set[str]) -> bool:
    if span_fold in allow:
        return True
    parts = [p for p in span_fold.split() if len(p) > 1]
    if parts and all(p in allow for p in parts):
        return True
    return any(span_fold in a or a in span_fold for a in allow if " " in a)


def scrub_ungrounded_proper_nouns(
    spoken: str,
    *,
    allowlist_sources: Sequence[str],
    language: str = "en",
    answer_text: str = "",
) -> str:
    """Rewrite clarify text that invents org/school names not in CV/JD/question.

    Multi-word TitleCase spans outside the allowlist trigger a generic probe.
    Single CapWords echoed from the candidate answer are kept (tech tokens
    like Redis/NestJS are valid follow-up anchors even when absent from CV).
    """
    cleaned = re.sub(r"\s+", " ", (spoken or "").strip())
    if not cleaned:
        return cleaned

    allow = _allowlist_tokens(*allowlist_sources)
    allow.update(_COMMON_SPOKEN_ALLOW)
    probe = _GENERIC_PROBE_VI if language == "vi" else _GENERIC_PROBE_EN

    for span in _PROPER_NOUN_RE.findall(cleaned):
        if not _noun_is_allowlisted(span.casefold(), allow):
            return probe

    # answer_text is retained for call-site compatibility / future allowlist
    # hydration; single CapWord echo scrub was removed (false-positive on tech).
    _ = answer_text

    return cleaned


def prepare_spoken_turn(
    text: str,
    *,
    allowlist_sources: Sequence[str],
    language: str = "en",
    max_words: int = DEFAULT_MAX_SPOKEN_WORDS,
    answer_text: str = "",
) -> str:
    """clamp → noun scrub → single-question truncate."""
    spoken = clamp_spoken_text(text, max_words=max_words)
    spoken = scrub_ungrounded_proper_nouns(
        spoken,
        allowlist_sources=allowlist_sources,
        language=language,
        answer_text=answer_text,
    )
    return enforce_single_question(spoken)


def format_history_block(
    turns: Sequence[Any],
    *,
    compressed_summary: str = "",
    n: int = DEFAULT_RECENT_TURNS,
) -> str:
    recent = trim_recent_turns(turns, n=n)
    lines = [f"{t.role}: {t.text}" for t in recent]
    history = "\n".join(lines) if lines else "(none)"
    summary = (compressed_summary or "").strip()
    if summary:
        return f"Earlier summary: {summary}\n\nRecent conversation:\n{history}"
    return history


# --- Duplicate-accepted metrics / auto-rollback (in-process) ---

_accepted_events: deque[float] = deque()
_main_q_events: deque[float] = deque()
_above_threshold_since: float | None = None
_guard_auto_disabled: bool = False


def duplicate_question_guard_enabled() -> bool:
    global _guard_auto_disabled
    if _guard_auto_disabled:
        return False
    raw = (os.getenv("DUPLICATE_QUESTION_GUARD_ENABLED", "true") or "").strip().lower()
    return raw not in ("0", "false", "off", "no")


def record_main_question(*, accepted_duplicate: bool = False) -> None:
    """Record a main-question emit for rolling alert metrics.

    Auto-rollback only flips a process flag when env
    DUPLICATE_GUARD_AUTO_ROLLBACK=true (default false) to avoid silencing
    the guard for all sessions after one noisy cohort.
    """
    global _above_threshold_since, _guard_auto_disabled
    now = time.monotonic()
    cutoff = now - DUPLICATE_ALERT_WINDOW_SEC
    _main_q_events.append(now)
    if accepted_duplicate:
        _accepted_events.append(now)
        logger.warning("interview.duplicate_question_accepted")
    while _main_q_events and _main_q_events[0] < cutoff:
        _main_q_events.popleft()
    while _accepted_events and _accepted_events[0] < cutoff:
        _accepted_events.popleft()

    total = len(_main_q_events)
    if total == 0:
        return
    ratio = len(_accepted_events) / total
    if ratio > DUPLICATE_ACCEPTED_ALERT_RATIO:
        if _above_threshold_since is None:
            _above_threshold_since = now
            logger.warning(
                "interview.duplicate_accepted_alert ratio=%.3f threshold=%.2f",
                ratio,
                DUPLICATE_ACCEPTED_ALERT_RATIO,
            )
        elif now - _above_threshold_since >= DUPLICATE_AUTO_ROLLBACK_SEC:
            allow = (
                os.getenv("DUPLICATE_GUARD_AUTO_ROLLBACK", "false") or ""
            ).strip().lower() in ("1", "true", "yes", "on")
            if allow and not _guard_auto_disabled:
                _guard_auto_disabled = True
                logger.error(
                    "interview.duplicate_guard_auto_disabled ratio=%.3f duration_s=%.0f",
                    ratio,
                    now - _above_threshold_since,
                )
    else:
        _above_threshold_since = None


def reset_duplicate_metrics_for_tests() -> None:
    """Test helper."""
    global _above_threshold_since, _guard_auto_disabled
    _accepted_events.clear()
    _main_q_events.clear()
    _above_threshold_since = None
    _guard_auto_disabled = False


def estimate_prompt_tokens(*parts: str) -> int:
    """Rough token estimate (~4 chars/token) for bucket metrics."""
    return sum(max(1, len(p) // 4) for p in parts if p)


def turn_count_bucket(n_turns: int) -> str:
    if n_turns <= 5:
        return "short"
    if n_turns <= 12:
        return "mid"
    return "long"


def build_covered_topics_hint(turns: Sequence[Any], *, max_items: int = 8) -> str:
    """Short list of prior interviewer questions for duplicate-regen prompts."""
    hints: list[str] = []
    for turn in _as_turns(turns):
        if turn.role not in ("assistant", "interviewer", "ai", "system"):
            continue
        snippet = turn.text.strip()
        if len(snippet) > 100:
            snippet = snippet[:97] + "…"
        if snippet:
            hints.append(snippet)
    if not hints:
        return ""
    return " | ".join(hints[-max_items:])
