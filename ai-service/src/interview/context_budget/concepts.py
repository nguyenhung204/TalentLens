"""Rubric -> short expected-concept list (no LLM, hot-path safe)."""

from __future__ import annotations

import re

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


_ENUM_PREFIX = re.compile(r"^\s*\(?\d+[.)]\s*")
_CODE_SPAN = re.compile(r"`[^`]*`")
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")
_HEAD_CUT = re.compile(
    r"\s+(?:—|–|-|because|since|which|that|để|vì|mà|allows?|is|are|lets?|enables?|"
    r"provides?|uses?|means?|helps?|cho phép|là|giúp|dùng để)\s+|[:—–]",
    re.I,
)
_EXAMPLE_SENTENCE = re.compile(r"^\s*(?:for example|for instance|e\.g\.|ví dụ|vd)", re.I)
_LEADING_GLUE = re.compile(
    r"^(?:in|on|at|like|for example|for instance|such as|the candidate (?:should|must) "
    r"(?:articulate|demonstrate|cover|explain|mention)\s*:?|ứng viên cần (?:nêu|thể hiện|làm rõ|nói)\s*:?|"
    r"trong|như|ví dụ)(?:\s+|$)",
    re.I,
)
MAX_CONCEPT_WORDS = 6


def _shorten(segment: str) -> str:
    """Reduce a long prose segment to its leading noun phrase."""
    seg = _LEADING_GLUE.sub("", re.sub(r"\([^()]*\)", "", _CODE_SPAN.sub("", segment))).strip(" 	.-;:")
    seg = _HEAD_CUT.split(seg, maxsplit=1)[0].strip(" 	.-;:")
    words = seg.split()[:MAX_CONCEPT_WORDS]
    while words and len(" ".join(words)) > 40:
        words.pop()
    return " ".join(words)


def sanitize_concepts(raw: object, *, max_concepts: int = 8) -> list[str]:
    """Validate concepts from any source (LLM JSON / HR input): strings only,
    trimmed, 2-40 chars, no duplicates."""
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple)):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        c = re.sub(r"\s+", " ", item.strip(" 	.-;:"))
        if len(c) > 40:
            c = _shorten(c)
        key = c.casefold()
        if len(c) < 2 or len(c) > 40 or key in seen or key in _CONCEPT_STOP:
            continue
        seen.add(key)
        out.append(c)
        if len(out) >= max_concepts:
            break
    return out


_PROSE_HINT = re.compile(
    r"\(\d+\)|[^\W\d_]{3,}[.!?]\s+[A-ZÀ-Ỹ]|(?:candidate should|ứng viên cần)", re.I
)


def _prose_concepts(
    blocks: list[str], seed: list[str], max_concepts: int
) -> list[str]:
    """Prose rubric (sentences / "(1) ...; (2) ..."): take the head of each clause."""
    heads: list[str] = list(seed)
    for block in blocks:
        for part in re.split(r"[;|]", re.sub(r"\(\d+\)", ";", block)):
            for sent in _SENTENCE_SPLIT.split(part.strip()):
                if _EXAMPLE_SENTENCE.match(sent):
                    continue
                head = _shorten(_ENUM_PREFIX.sub("", sent.strip()))
                if head:
                    heads.append(head)
    return sanitize_concepts(heads, max_concepts=max_concepts)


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

    if _PROSE_HINT.search(text):
        prose = _prose_concepts(blocks, [], max_concepts)
        if len(prose) >= 2:
            return prose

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
        if key in seen or key in _CONCEPT_STOP or _EXAMPLE_SENTENCE.fullmatch(c):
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

    if len(out) < 2:
        out = _prose_concepts(blocks, out, max_concepts) or out

    return out
