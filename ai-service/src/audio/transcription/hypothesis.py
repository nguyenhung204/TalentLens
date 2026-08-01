"""Hypothesis quality filters (hallucination / degenerate Whisper output)."""

from __future__ import annotations

import re
from collections import Counter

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
        "it interview. technical terms:",
        "it interview technical terms",
        "phỏng vấn it. thuật ngữ kỹ thuật",
        "phỏng vấn it. thuật ngữ kỹ thuật:",
        "it interview",
        "it interview.",
        "phỏng vấn it",
        "phỏng vấn it.",
        "technical terms",
        "technical terms:",
        "thuật ngữ kỹ thuật",
        "thuật ngữ kỹ thuật:",
        "keywords:",
        "i'm gonna go to the bathroom",
        "im gonna go to the bathroom",
        "i'm gonna go",
        "i'm gonna leave now",
        "i'm out",
        "alo",
        "alo alo",
        "hello alo",
        # Non-speech / YouTube-style tags and short-window hallucinations.
        "*sad music*",
        "sad music",
        "*music*",
        "i'm not sure what i'm saying",
        "im not sure what im saying",
        "i'm not sure what i'm doing",
        "im not sure what im doing",
        "i'm going to go to the next slide",
        "im going to go to the next slide",
        "i'll go back to the next slide",
        "ill go back to the next slide",
        "and then i'll go back to the next slide",
        "i'm going to ask you a question",
        "information technology",
        "information technology,",
        "i'm a monster",
        "im a monster",
        "all the way to do this is the same thing",
        "okay, here we go",
        "ok, here we go",
        "here we go",
        "okay here we go",
        "and i'll leave the computer",
        "i'll leave the computer",
        "i want to call",
        "thanks",
        "thanks.",
        "i'm a good word of that",
        # Conversational fillers Whisper invents on loud non-speech / room noise.
        "all the way around",
        "all the way around.",
        "and then, we have to go ahead and see",
        "and then we have to go ahead and see",
        "and then, we have to go ahead and see.",
        "so, i can't wait to see it",
        "so i can't wait to see it",
        "i can't wait to see it",
        "can't wait to see it",
        "i'm going to get that",
        "im going to get that",
        "so i'm not going to go",
        "so i am not going to go",
        "so, i'm going to go ahead and go ahead a",
        "continue",
        "continue.",
        "all right",
        "all right.",
        "alright",
        "alright.",
    }
)

# Whole-utterance conversational hallucinations (noise → English filler).
# Anchored fullmatch only — never substring-search, or valid answers like
# "I'll go ahead and see how the API responds" get discarded.
_CONVERSATIONAL_HALLUCINATION_RE = re.compile(
    r"^(?:"
    r"all the way around|"
    r"and then,?\s*we have to go ahead and see|"
    r"so,?\s*i can'?t wait to see it|"
    r"i can'?t wait to see it|"
    r"can'?t wait to see it|"
    r"i'?m going to get that|"
    r"so,?\s*i'?m not going to go|"
    r"so,?\s*i'?m going to go ahead and go ahead\s*a?"
    r")$",
    re.IGNORECASE,
)

# Ultra-short fillers Whisper invents on noise — almost never interview answers.
_SHORT_NOISE_FILLERS = frozenset(
    {
        "continue",
        "all right",
        "alright",
        "okay then",
        "ok then",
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
    """Strip YouTube-style sound tags and collapse whitespace."""
    # *sad music*, *applause*, [MUSIC], etc.
    cleaned = re.sub(r"\*+[^*]*\*+", " ", text)
    cleaned = re.sub(r"\[[^\]]*\]", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def is_degenerate_repetition(
    text: str, max_consecutive_repeat: int = 4
) -> bool:
    """True when a unigram or bigram repeats consecutively ≥ N times.

    Catches ``IT, IT, IT, IT`` and ``Ngoại Ma Ngoại Ma Ngoại Ma Ngoại Ma``.
    Bigrams are checked as non-overlapping units so alternating pairs match.
    """
    if not text:
        return False
    words = re.findall(r"\b\w+\b", text.lower(), flags=re.UNICODE)
    if len(words) < max_consecutive_repeat:
        return False
    for n in (1, 2):
        need = n * max_consecutive_repeat
        if len(words) < need:
            continue
        for i in range(len(words) - need + 1):
            unit = words[i : i + n]
            if all(
                words[i + k * n : i + (k + 1) * n] == unit
                for k in range(max_consecutive_repeat)
            ):
                return True
    return False


def is_degenerate_hypothesis(text: str) -> bool:
    """True for repetitive / known-garbage Whisper outputs (not real speech)."""
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return True
    if is_degenerate_repetition(cleaned):
        return True
    # After stripping *...*/[...], nothing alphanumeric left (e.g. lone ".").
    if not re.search(r"[0-9A-Za-zÀ-ỹ]", cleaned):
        return True
    folded = cleaned.casefold().strip(".,!?;:\"'")
    if not folded:
        return True
    if folded in _KNOWN_HALLUCINATION_PHRASES:
        return True
    if _CONVERSATIONAL_HALLUCINATION_RE.fullmatch(folded):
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
    # Prompt-stem echo (with or without repetition / trailing "Technical terms").
    if re.fullmatch(
        r"(it interview\.?\s*)+",
        folded,
    ) or re.fullmatch(
        r"(phỏng vấn it\.?\s*)+",
        folded,
    ):
        return True
    if re.fullmatch(
        r"(it interview\.?\s*)*(technical terms:?\.?\s*)+",
        folded,
    ):
        return True
    if re.fullmatch(
        r"(phỏng vấn it\.?\s*)*(thuật ngữ kỹ thuật:?\.?\s*)+",
        folded,
    ):
        return True
    # Whisper sometimes echoes only the keyword priming line.
    if re.fullmatch(r"keywords:?\s*([a-z0-9.+#/-]+\s*,\s*)*[a-z0-9.+#/-]+\.?", folded):
        return True
    # Stem + optional "Technical terms" with little/no real content after.
    if re.fullmatch(
        r"it interview\.?\s*(technical terms:?\.?\s*)*.{0,20}",
        folded,
    ):
        return True
    if re.fullmatch(
        r"phỏng vấn it\.?\s*(thuật ngữ kỹ thuật:?\.?\s*)*.{0,20}",
        folded,
    ):
        return True
    if folded in _MIC_CHECK_PHRASES:
        return True
    if _MIC_CHECK_RE.match(cleaned):
        return True
    # ≤4-token noise fillers with no interview content.
    words = [w for w in re.split(r"\s+", folded) if w]
    if 1 <= len(words) <= 4:
        compact_filler = re.sub(r"[^\w\s]+", "", folded, flags=re.UNICODE).strip()
        if compact_filler in _SHORT_NOISE_FILLERS or folded.rstrip(".!,?") in _SHORT_NOISE_FILLERS:
            return True
    # Whisper often wraps non-speech as "*sad music*" / "*applause*".
    if "*" in text or ("[" in text and "]" in text):
        # Raw tags before normalize — also catch tag-only / tag-heavy lines.
        if re.fullmatch(r"[\s*\[\].,!?;:'\"-]*", text.strip()):
            return True
    if "sad music" in folded or "loud music" in folded:
        return True
    # Common silence / YouTube-cut hallucinations.
    if "next slide" in folded:
        return True
    if "not sure what i" in folded:
        return True
    if "all the way to do this is the same thing" in folded:
        return True
    # "here we go" alone is Whisper noise; longer answers may legitimately say it.
    words_for_filler = [w for w in re.split(r"\s+", folded) if w]
    if "here we go" in folded and len(words_for_filler) <= 6:
        return True
    if "i can't hear you" in folded or "i can hear you" in folded:
        return True
    if re.fullmatch(r"(thank(s| you)[.,!]?\s*){2,}", folded):
        return True
    # Near-duplicate sentence repeated 2+ times (classic short-window garbage).
    if re.search(
        r"(.{12,}?[.!?])\s+\1",
        folded,
    ):
        return True
    # Repeated "Hello? Hello? Hello?" style mic checks
    if re.fullmatch(r"(hello\??\s*){3,}", folded):
        return True
    if re.fullmatch(r"(alo\s*){2,}", folded):
        return True

    words = [w for w in re.split(r"\s+", folded) if w]
    tokens = [re.sub(r"[^\w]+", "", w, flags=re.UNICODE) for w in words]
    tokens = [t for t in tokens if t]
    if len(tokens) >= 2 and len(set(tokens)) == 1:
        return True
    if len(tokens) >= 4:
        unique = set(tokens)
        if unique and len(unique) / len(tokens) <= 0.35:
            return True
        # Noise beam-search garbage: "KENI, KENI, KENI, JEMI, JEMI"
        counts = Counter(tokens)
        top_token, top_count = counts.most_common(1)[0]
        if top_count >= 3 and top_count / len(tokens) >= 0.35 and len(top_token) <= 8:
            return True
        short = [t for t in tokens if len(t) <= 6]
        if len(short) >= 4 and len(set(short)) / len(short) <= 0.5:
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
        counts_ch: dict[str, int] = {}
        for ch in compact:
            counts_ch[ch] = counts_ch.get(ch, 0) + 1
        if max(counts_ch.values()) / len(compact) >= 0.45:
            return True
    return False
