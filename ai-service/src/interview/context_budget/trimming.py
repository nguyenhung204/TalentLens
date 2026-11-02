"""Turn trimming, rolling summary, keyword context and history formatting."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from .text import _WORD_RE, _tokens

DEFAULT_RECENT_TURNS = 5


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
