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


def is_youtube_cta_hallucination(folded: str) -> bool:
    """True for YouTube / short-form CTA hallucinations (VI + EN substrings)."""
    if "la la school" in folded or "lalaschool" in folded:
        return True
    if "không bỏ lỡ những video" in folded or "không bỏ lỡ video" in folded:
        return True
    if "hãy subscribe" in folded:
        return True
    if "subscribe" in folded and (
        "kênh" in folded
        or "channel" in folded
        or "la la school" in folded
        or "lalaschool" in folded
        or "không bỏ lỡ" in folded
        or "video hấp dẫn" in folded
        or "please subscribe" in folded
    ):
        return True
    return False


def is_degenerate_repetition(
    text: str, max_consecutive_repeat: int = 2
) -> bool:
    """True when a unigram or bigram repeats consecutively ≥ N times.

    Default N=2 catches VI short-window loops (``hình hình``, ``cổ tích cổ tích``,
    trailing ``nhất nhất``) without waiting for a third echo.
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


# Non-Vietnamese Latin scripts Whisper invents under a forced VI lock.
_FOREIGN_LATIN_UNDER_VI = frozenset(
    {
        "hvernig",
        "hann",
        "hala",
        "hver",
        "það",
        "thad",
        "ekki",
    }
)
_NORDIC_CHARS_RE = re.compile(r"[ðþæøåÐÞÆØÅ]")


def is_degenerate_hypothesis(text: str) -> bool:
    """True for repetitive / known-garbage Whisper outputs (not real speech)."""
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return True
    if is_degenerate_repetition(cleaned):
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


_VI_DIACRITIC_RE = re.compile(
    r"[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]",
    re.IGNORECASE,
)

# Single-token EN fillers that appear under a VI language lock on noise.
_EN_SINGLE_UNDER_VI = frozenset(
    {
        "baiting",
        "okay",
        "ok",
        "alright",
        "right",
        "yes",
        "no",
        "hello",
        "thanks",
        "continue",
        "sorry",
        "what",
        "huh",
        "hmm",
        "uh",
        "um",
    }
)

# Function / filler words that mark English prose (not tech token lists).
_EN_FUNCTION_UNDER_VI = frozenset(
    {
        "a",
        "an",
        "the",
        "and",
        "or",
        "but",
        "to",
        "of",
        "in",
        "on",
        "for",
        "is",
        "are",
        "was",
        "were",
        "be",
        "i",
        "im",
        "i'm",
        "you",
        "we",
        "my",
        "me",
        "not",
        "no",
        "yes",
        "dont",
        "don't",
        "go",
        "big",
        "all",
        "right",
        "then",
        "so",
        "just",
        "like",
        "get",
        "got",
        "see",
        "wait",
        "here",
        "there",
        "this",
        "that",
        "what",
        "when",
        "how",
        "can",
        "will",
        "okay",
        "ok",
        "alright",
        "continue",
        "thanks",
        "hello",
        "baiting",
    }
)


def is_latin_dominant_under_vi_lock(text: str) -> bool:
    """True when a VI-locked decode emits English/Latin noise with no VI script.

    Language lock alone does not ban Latin orthography; Whisper still invents
    English fillers on silence / room noise. Reject English prose / fillers;
    keep tech token lists (React, Docker) and real Vietnamese.
    """
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return False
    if _VI_DIACRITIC_RE.search(cleaned):
        return False
    folded = cleaned.casefold().strip(".,!?;:\"'")
    if not folded:
        return False
    if folded in _KNOWN_HALLUCINATION_PHRASES:
        return True
    if is_youtube_cta_hallucination(folded):
        return True
    if _CONVERSATIONAL_HALLUCINATION_RE.fullmatch(folded):
        return True
    if _NORDIC_CHARS_RE.search(cleaned):
        return True
    latin_words = re.findall(r"[A-Za-zðþæøå']{2,}", cleaned, flags=re.IGNORECASE)
    if not latin_words:
        return False
    letters = re.findall(r"[A-Za-zÀ-ỹðþæøå]", cleaned, flags=re.IGNORECASE)
    if letters:
        ascii_ratio = sum(1 for c in letters if ord(c) < 128) / len(letters)
        if ascii_ratio < 0.9:
            # Non-ASCII Latin (Nordic etc.) with no VI diacritics → reject.
            return True
    lowered = [re.sub(r"[^a-zðþæøå]", "", w.lower()) for w in latin_words]
    lowered = [w for w in lowered if w]
    if not lowered:
        return False
    if any(w in _FOREIGN_LATIN_UNDER_VI for w in lowered):
        return True
    if len(lowered) == 1:
        return lowered[0] in _EN_SINGLE_UNDER_VI
    # Multi-word: require ≥2 English function/filler words so undiacritized
    # Vietnamese like "toi co the lam viec" (one accidental "the") is kept,
    # while "Don't go big big" / "All right then" still reject.
    en_hits = sum(1 for w in lowered if w in _EN_FUNCTION_UNDER_VI)
    return en_hits >= 2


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
