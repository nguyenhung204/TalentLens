"""Hypothesis quality filters (hallucination / degenerate Whisper output)."""

from __future__ import annotations

import re

_KNOWN_HALLUCINATION_PHRASES = frozenset(
    {
        "thanks for watching",
        "thank you for watching",
        "thanks for watching!",
        "thank you for watching!",
        "thank you for your support",
        "thanks for your support",
        "please subscribe",
        "subscribe",
        "thank you",
        "thanks for watching please subscribe",
        "mbc news",
        "字幕由 Amara.org 社群提供",
        "bye bye",
        "bye-bye",
        "night night",
        "go home, night night with richard sherman",
        "the candidate is answering a question",
        "the candidate is answering in english",
        "the candidate is answering in english. the candidate is answering in english",
        "this is a job interview",
        "this is a job interview. the candidate is answering a question.",
        "this is a professional job interview",
        "professional it interview",
        "buổi phỏng vấn it chuyên nghiệp",
        "ứng viên đang trả lời bằng tiếng việt",
        "it interview. technical terms",
        "phỏng vấn it. thuật ngữ kỹ thuật",
        "i'm gonna go to the bathroom",
        "im gonna go to the bathroom",
        "i'm gonna go",
        "i'm gonna leave now",
        "i'm out",
        "alo",
        "alo alo",
        "hello alo",
    }
)

# Single-token / mic-check phrases that are never real interview answers.
_MIC_CHECK_PHRASES = frozenset(
    {
        "hello",
        "hello?",
        "hi",
        "hi?",
        "hey",
        "hey?",
        "hey hey",
        "ok",
        "okay",
        "test",
        "can you hear",
        "can you hear?",
        "can you hear me",
        "can you hear me?",
        "are you there",
        "are you there?",
        "what",
        "what?",
        "alo",
        "alo?",
    }
)

_MIC_CHECK_RE = re.compile(
    r"^(hello|hi|hey|test|ok|okay|can you hear( me)?|are you there|what|alo|"
    r"hello\s*alo)[\s?.!,]*$",
    re.IGNORECASE,
)


def normalize_hypothesis(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def is_degenerate_hypothesis(text: str) -> bool:
    """True for repetitive / known-garbage Whisper outputs (not real speech)."""
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return True
    folded = cleaned.casefold().strip(".,!?;:\"'")
    if folded in _KNOWN_HALLUCINATION_PHRASES:
        return True
    # Prompt-echo / podcast / YouTube outro leaks.
    if "the candidate is answering" in folded:
        return True
    if "ứng viên đang trả lời" in folded:
        return True
    if "thank you for your support" in folded or "thanks for your support" in folded:
        return True
    if "thanks for watching" in folded or "thank you for watching" in folded:
        return True
    if "night night" in folded:
        return True
    if "richard sherman" in folded:
        return True
    if folded in _MIC_CHECK_PHRASES:
        return True
    if _MIC_CHECK_RE.match(cleaned):
        return True
    # Repeated "Hello? Hello? Hello?" style mic checks
    if re.fullmatch(r"(hello\??\s*){3,}", folded):
        return True
    if re.fullmatch(r"(alo\s*){2,}", folded):
        return True

    words = [w for w in re.split(r"\s+", folded) if w]
    if len(words) >= 2:
        stems = [re.sub(r"[^\w]+", "", w, flags=re.UNICODE) for w in words]
        stems = [s for s in stems if s]
        if stems and len(set(stems)) == 1:
            return True
    if len(words) >= 4:
        unique = {re.sub(r"[^\w]+", "", w, flags=re.UNICODE) for w in words}
        unique.discard("")
        if unique and len(unique) / len(words) <= 0.35:
            return True

    compact = re.sub(r"\s+", "", folded)
    if len(compact) >= 16:
        for size in (1, 2, 3, 4):
            unit = compact[:size]
            if unit and compact == unit * (len(compact) // size) + compact[
                : len(compact) % size
            ]:
                if len(compact) >= size * 6:
                    return True
        counts: dict[str, int] = {}
        for ch in compact:
            counts[ch] = counts.get(ch, 0) + 1
        if max(counts.values()) / len(compact) >= 0.45:
            return True
    return False
