"""Hypothesis quality filters (hallucination / degenerate Whisper output)."""

from __future__ import annotations

import re
import unicodedata
from collections import Counter

from .hallucination_phrases import (  # noqa: F401 — re-exported (public API)
    _CONVERSATIONAL_HALLUCINATION_RE,
    _FOREIGN_LATIN_UNDER_VI,
    _KNOWN_HALLUCINATION_PHRASES,
    _MIC_CHECK_PHRASES,
    _MIC_CHECK_RE,
    _NORDIC_CHARS_RE,
    _SHORT_NOISE_FILLERS,
    _VI_DIACRITIC_RE,
    HALLUCINATION_PHRASES_EN,
    HALLUCINATION_PHRASES_VI,
    is_hallucination_phrase,
    is_youtube_cta_hallucination,
    normalize_hypothesis,
)
from .language_filters import is_latin_dominant_under_vi_lock  # noqa: F401

# Consecutive repeats of one unigram/bigram that mark a decode loop. N=3:
# N=2 dropped legitimate emphasis/reduplication ("rất rất", "từ từ").
DEFAULT_MAX_CONSECUTIVE_REPEAT = 3

# Vietnamese reduplication / emphasis that is real speech when doubled; a
# whitelisted unit is allowed one extra repeat before it counts as a loop.
VI_REDUPLICATION_WHITELIST = frozenset(
    {
        "rất", "từ", "dần", "nhiều", "lâu", "thường", "mãi", "đời", "ngày",
        "người", "nhà", "đâu", "ai", "gì", "xa", "cao", "vừa", "hơi", "sơ",
        "qua", "nhanh", "chậm", "đều", "khá", "thật", "cứ", "mỗi", "lần",
        "chút", "luôn", "liền", "ngay", "đi", "nào", "vâng", "dạ", "có",
        "không", "đúng", "very", "so", "really", "yes", "no",
    }
)


def _is_whitelisted_unit(unit: list[str]) -> bool:
    return len(unit) == 1 and unit[0] in VI_REDUPLICATION_WHITELIST


def is_degenerate_repetition(
    text: str, max_consecutive_repeat: int = DEFAULT_MAX_CONSECUTIVE_REPEAT
) -> bool:
    """True when a unigram or bigram repeats consecutively ≥ N times.

    Default N=3; whitelisted Vietnamese reduplication ("rất rất rất") needs
    N+1. Bigrams are checked as non-overlapping units so alternating pairs
    match ("cổ tích cổ tích cổ tích").
    """
    if not text:
        return False
    words = re.findall(r"\b\w+\b", text.lower(), flags=re.UNICODE)
    for n in (1, 2):
        for i in range(len(words) - n + 1):
            unit = words[i : i + n]
            need_repeats = max_consecutive_repeat + (
                1 if _is_whitelisted_unit(unit) else 0
            )
            if len(words) - i < n * need_repeats:
                continue
            if all(
                words[i + k * n : i + (k + 1) * n] == unit
                for k in range(need_repeats)
            ):
                return True
    return False


# Role-keyword priming bleed — Whisper echoes mangled VI job titles on noise.
_ROLE_HOTWORD_ECHO_RE = re.compile(
    r"^(?:"
    r"k[ỹyỳ]\s*s[ưừu]\s*ph[ầảáa]n(?:g)?(?:\s*m[ềe]m)?|"
    r"l[ậạa]p\s*tr[ìiỉ]\s*nh?\s*vi[êe]n|"
    r"l[ậạa]p\s*tr[ìiỉ]nh\s*vi[êe]n"
    r")"
    r"(?:[\s,;:.–-]+(?:"
    r"k[ỹyỳ]\s*s[ưừu]\s*ph[ầảáa]n(?:g)?(?:\s*m[ềe]m)?|"
    r"l[ậạa]p\s*tr[ìiỉ]\s*nh?\s*vi[êe]n|"
    r"l[ậạa]p\s*tr[ìiỉ]nh\s*vi[êe]n"
    r"))*"
    r"[\s.,!?;:'\"-]*$",
    re.IGNORECASE | re.UNICODE,
)


def is_role_hotword_echo(text: str) -> bool:
    """True when the utterance is only a (possibly mangled) role hotword echo."""
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return False
    folded = cleaned.casefold().strip(".,!?;:\"'")
    return bool(_ROLE_HOTWORD_ECHO_RE.fullmatch(folded))



# F9: Whisper sometimes replays its own initial prompt as the transcript. A
# hypothesis is such an echo when it has at least this many tokens and at least
# this share of them occur in the prompt of the same decode.
PROMPT_ECHO_MIN_TOKENS = 5
PROMPT_ECHO_MIN_COVERAGE = 0.8

_PROMPT_TOKEN_RE = re.compile(r"[^\W_]+", flags=re.UNICODE)


def _prompt_tokens(text: str) -> list[str]:
    return _PROMPT_TOKEN_RE.findall(unicodedata.normalize("NFC", text).casefold())


def prompt_echo_stats(text: str, prompt: str) -> tuple[int, float]:
    """``(token count, share of tokens found in the prompt)``; ``(0, 0.0)`` w/o prompt."""
    if not prompt:
        return 0, 0.0
    vocab = set(_prompt_tokens(prompt))
    heard = _prompt_tokens(text)
    if not heard:
        return 0, 0.0
    return len(heard), sum(1 for tok in heard if tok in vocab) / len(heard)


def is_prompt_echo(text: str, prompt: str) -> bool:
    """True when ``text`` replays all or most of ``prompt`` (never for a short answer)."""
    count, coverage = prompt_echo_stats(text, prompt)
    return count >= PROMPT_ECHO_MIN_TOKENS and coverage >= PROMPT_ECHO_MIN_COVERAGE


def is_degenerate_hypothesis(
    text: str,
    *,
    max_consecutive_repeat: int = DEFAULT_MAX_CONSECUTIVE_REPEAT,
    prompt: str = "",
) -> bool:
    """True for repetitive / known-garbage Whisper outputs (not real speech).

    ``prompt`` is the initial prompt of the decode that produced ``text``; when
    given, a replay of it counts as garbage (F9).
    """
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return True
    if is_prompt_echo(cleaned, prompt):
        return True
    if is_degenerate_repetition(cleaned, max_consecutive_repeat):
        return True
    if is_hallucination_phrase(cleaned):
        return True
    if is_role_hotword_echo(cleaned):
        return True
    # Mangled hotword bleed ("phần mềm" → "phầng") never appears in real speech.
    # Match only the mangled forms as a standalone token so real words like
    # "phảng" (phảng phất) or "phang" inside a longer answer are not dropped.
    if re.search(
        r"(?<![\wÀ-ỹ])ph[ầá]ng(?![\wÀ-ỹ])", cleaned, flags=re.IGNORECASE
    ):
        return True
    # After stripping *...*/[...], nothing alphanumeric left (e.g. lone ".").
    if not re.search(r"[0-9A-Za-zÀ-ỹ]", cleaned):
        return True
    folded = cleaned.casefold().strip(".,!?;:\"'")
    if not folded:
        return True
    if folded in _KNOWN_HALLUCINATION_PHRASES:
        return True
    if is_youtube_cta_hallucination(folded):
        return True
    if _CONVERSATIONAL_HALLUCINATION_RE.fullmatch(folded):
        return True
    # Icelandic / Nordic garbage under forced VI (e.g. "Hvernig hann hann?").
    if _NORDIC_CHARS_RE.search(cleaned):
        return True
    latin_toks = [
        re.sub(r"[^a-zðþæøå]", "", w.lower())
        for w in re.findall(r"[A-Za-zÀ-ỹðþæøå']+", cleaned)
    ]
    latin_toks = [t for t in latin_toks if t]
    if latin_toks and not _VI_DIACRITIC_RE.search(cleaned):
        foreign_hits = sum(1 for t in latin_toks if t in _FOREIGN_LATIN_UNDER_VI)
        if foreign_hits >= 1 and len(latin_toks) <= 6:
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
    if (
        len(tokens) >= 2
        and len(set(tokens)) == 1
        and not (len(tokens) == 2 and tokens[0] in VI_REDUPLICATION_WHITELIST)
    ):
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


_WORD_SPLIT = re.compile(r"[^\wÀ-ỹ]+", re.UNICODE)


def normalize_for_jaccard(text: str) -> str:
    """Casefold, strip punctuation, collapse whitespace for VI-stable Jaccard."""
    cleaned = normalize_hypothesis(text or "")
    cleaned = cleaned.casefold()
    cleaned = re.sub(r"[^\wÀ-ỹ\s]+", " ", cleaned, flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def _token_set(text: str) -> set[str]:
    norm = normalize_for_jaccard(text)
    return {
        t
        for t in _WORD_SPLIT.split(norm)
        if len(t) > 1
    }


def token_jaccard(a: str, b: str) -> float:
    """Jaccard similarity over alphanumeric tokens (case-insensitive)."""
    sa, sb = _token_set(a), _token_set(b)
    if not sa and not sb:
        return 1.0
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(len(sa | sb))


_PROPER_SPAN = re.compile(
    r"\b(?:[A-ZÀ-Ỹ][\wÀ-ỹ]*"
    r"(?:\s+(?:(?:of|and|the|de|da|van|von)\s+)?[A-ZÀ-Ỹ][\wÀ-ỹ]*){1,5})\b"
)


def prefer_stable_partial(
    partial: str,
    final: str,
    *,
    jaccard_threshold: float = 0.3,
) -> str:
    """Keep last-good partial when final diverges hard (STT entity flip).

    Example: partial mentions \"Industrial University…\" but final becomes
    \"University of Michigan\" / \"Sharkware\" → keep partial.

    Two-way: if *both* sides drop a multi-word proper span the other has,
    treat it as a conflict and fall through to Jaccard / informativeness
    (avoids locking a hallucinated partial when the final is correct).
    """
    p = (partial or "").strip()
    f = (final or "").strip()
    if not p:
        return f
    if not f:
        return p

    j = token_jaccard(p, f)

    def _missing_spans(src: str, dst: str) -> list[str]:
        out: list[str] = []
        for span in _PROPER_SPAN.findall(src):
            if len(span.split()) < 2:
                continue
            if span.casefold() in dst.casefold():
                continue
            out.append(span)
        return out

    missing_in_final = _missing_spans(p, f)
    missing_in_partial = _missing_spans(f, p)

    # Final dropped an entity and did not introduce a competing one → keep partial.
    if missing_in_final and not missing_in_partial:
        return p
    # Partial lacked an entity the final introduced → keep final.
    if missing_in_partial and not missing_in_final:
        return f
    # Both sides have competing multi-word entities → prefer richer hypothesis.
    if missing_in_final and missing_in_partial:
        return p if len(_token_set(p)) >= len(_token_set(f)) else f

    if j >= jaccard_threshold:
        return f

    # Wild rewrite with low overlap → keep the more informative hypothesis
    return p if len(_token_set(p)) >= len(_token_set(f)) else f
