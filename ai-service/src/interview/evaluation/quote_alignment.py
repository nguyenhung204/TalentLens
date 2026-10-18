"""Fuzzy-match Evidence Hunter quotes onto sentence chapters (no LLM timestamps)."""

from __future__ import annotations

import difflib
import re
from typing import Any, Sequence

QUOTE_MATCH_THRESHOLD = 0.85
_WS = re.compile(r"\s+")


def _norm(text: str) -> str:
    return _WS.sub(" ", (text or "").casefold()).strip()


def align_quote_to_chapters(
    quote: str,
    chapters: Sequence[dict[str, Any]],
    *,
    threshold: float = QUOTE_MATCH_THRESHOLD,
) -> tuple[int | None, int | None]:
    """Return (start_ms, end_ms) for the best chapter/window match, or (None, None)."""
    needle = _norm(quote)
    if len(needle) < 8 or not chapters:
        return None, None

    best_ratio = 0.0
    best: dict[str, Any] | None = None
    best_end: dict[str, Any] | None = None

    texts = [_norm(str(ch.get("sentence_text") or "")) for ch in chapters]
    for i, text in enumerate(texts):
        if not text:
            continue
        ratio = difflib.SequenceMatcher(None, needle, text).ratio()
        if needle in text or text in needle:
            ratio = max(ratio, 0.92)
        if ratio > best_ratio:
            best_ratio = ratio
            best = chapters[i]
            best_end = chapters[i]

        if i + 1 < len(texts) and texts[i + 1]:
            window = _norm(f"{text} {texts[i + 1]}")
            wr = difflib.SequenceMatcher(None, needle, window).ratio()
            if needle in window:
                wr = max(wr, 0.92)
            if wr > best_ratio:
                best_ratio = wr
                best = chapters[i]
                best_end = chapters[i + 1]

    if best is None or best_ratio < threshold:
        return None, None
    start = best.get("start_ms")
    end = (best_end or best).get("end_ms")
    try:
        start_i = int(start)
        end_i = int(end)
    except (TypeError, ValueError):
        return None, None
    if start_i < 0:
        return None, None
    return start_i, max(start_i, end_i)


# Markers the evaluator transcript wraps around low-confidence STT spans. A
# quote copied with the marker still counts as the candidate's words.
_UNCLEAR_MARKER = re.compile(r"\[(?:nghe không rõ|unclear audio):\s*(.*?)\]", re.IGNORECASE)
_EDGE_PUNCT = " \t\r\n\"'“”‘’«».,;:!?…-–—()[]"
FUZZY_QUOTE_MIN_CHARS = 8


def normalize_quote(text: str) -> str:
    """Casefold, unwrap unclear-audio markers, collapse whitespace, trim punctuation."""
    unwrapped = _UNCLEAR_MARKER.sub(lambda m: m.group(1), text or "")
    return _norm(unwrapped).strip(_EDGE_PUNCT)


def quote_found_in(
    quote: str,
    texts: Sequence[str],
    *,
    threshold: float = QUOTE_MATCH_THRESHOLD,
) -> bool:
    """True when ``quote`` is (fuzzily) a verbatim span of one of ``texts``.

    Exact containment always matches. Otherwise a word window of the quote's
    length (±2 words) is compared with difflib, so small STT/punctuation drift
    passes while an invented sentence does not. Very short quotes must match
    exactly — fuzzy matching three characters proves nothing.
    """
    needle = normalize_quote(quote)
    if not needle:
        return False
    haystacks = [normalize_quote(t) for t in texts if t and t.strip()]
    if any(needle in hay for hay in haystacks):
        return True
    if len(needle) < FUZZY_QUOTE_MIN_CHARS:
        return False
    needle_words = needle.split()
    width = len(needle_words)
    for hay in haystacks:
        words = hay.split()
        if not words:
            continue
        for size in range(max(1, width - 2), width + 3):
            if size > len(words):
                if difflib.SequenceMatcher(None, needle, hay).ratio() >= threshold:
                    return True
                break
            for start in range(0, len(words) - size + 1):
                window = " ".join(words[start : start + size])
                if difflib.SequenceMatcher(None, needle, window).ratio() >= threshold:
                    return True
    return False


def load_sentence_chapters(session_id: str) -> list[dict[str, Any]]:
    """Best-effort load of interview_sentence_chapters; empty on failure."""
    if not session_id:
        return []
    try:
        from audit.rich_media.tts_clips import default_db_connect

        conn = default_db_connect()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT question_index, sentence_index, start_ms, end_ms, sentence_text
                    FROM interview_sentence_chapters
                    WHERE session_id = %s
                    ORDER BY start_ms ASC, question_index ASC, sentence_index ASC
                    """,
                    (session_id,),
                )
                rows = cur.fetchall()
        finally:
            conn.close()
    except Exception:  # noqa: BLE001
        return []
    out: list[dict[str, Any]] = []
    for row in rows:
        out.append(
            {
                "question_index": row[0],
                "sentence_index": row[1],
                "start_ms": row[2],
                "end_ms": row[3],
                "sentence_text": row[4],
            }
        )
    return out
