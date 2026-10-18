"""Language-lock filters: reject English/Latin noise under a Vietnamese lock.

Split from :mod:`audio.transcription.hypothesis`. Code-switching is normal in
Vietnamese technical interviews ("em deploy lên Kubernetes"), so these filters
only reject text that is Latin-dominant *and* looks like English prose or a
known hallucination — never a Vietnamese utterance carrying English terms.
"""

from __future__ import annotations

import re

from .hallucination_phrases import (
    _CONVERSATIONAL_HALLUCINATION_RE,
    _FOREIGN_LATIN_UNDER_VI,
    _KNOWN_HALLUCINATION_PHRASES,
    _NORDIC_CHARS_RE,
    _VI_DIACRITIC_RE,
    is_hallucination_phrase,
    is_youtube_cta_hallucination,
    normalize_hypothesis,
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


# Tech-looking tokens (CamelCase, digits, ".js", "C#", "CI/CD", ALLCAPS):
# their presence marks a code-switched technical phrase, not English filler.
_TECH_TOKEN_RE = re.compile(
    r"(?:[A-Z][a-z]+[A-Z]\w*|\w*\d\w*|\w+\.\w+|\w+[+#]+|\w+/\w+|\b[A-Z]{2,}\b)"
)


# Common interview tech vocabulary that is written in plain lowercase/Title
# case (so _TECH_TOKEN_RE cannot see it).
_TECH_TERMS = frozenset(
    {
        "docker", "kubernetes", "react", "angular", "vue", "backend", "frontend",
        "fullstack", "api", "database", "deploy", "server", "cloud", "python",
        "java", "golang", "typescript", "javascript", "postgresql", "mysql",
        "redis", "kafka", "microservices", "framework", "cache", "pipeline",
        "cluster", "aws", "azure", "linux", "git", "agile", "scrum", "testing",
    }
)


def _is_strong_noise(folded: str, cleaned: str) -> bool:
    return bool(
        folded in _KNOWN_HALLUCINATION_PHRASES
        or is_youtube_cta_hallucination(folded)
        or is_hallucination_phrase(folded)
        or _CONVERSATIONAL_HALLUCINATION_RE.fullmatch(folded)
        or _NORDIC_CHARS_RE.search(cleaned)
    )


def is_latin_dominant_under_vi_lock(
    text: str, *, utterance_has_vietnamese: bool = False
) -> bool:
    """True when a VI-locked decode emits English/Latin noise with no VI script.

    Language lock alone does not ban Latin orthography; Whisper still invents
    English fillers on silence / room noise. Reject English prose / fillers;
    keep tech token lists (React, Docker) and real Vietnamese.

    ``utterance_has_vietnamese``: another segment of the same utterance is
    Vietnamese, so this Latin segment is code-switching ("... for the
    backend") and is kept unless it is a known hallucination.
    """
    cleaned = normalize_hypothesis(text)
    if not cleaned:
        return False
    if _VI_DIACRITIC_RE.search(cleaned):
        return False
    folded = cleaned.casefold().strip(".,!?;:\"'")
    if not folded:
        return False
    if _is_strong_noise(folded, cleaned):
        return True
    if utterance_has_vietnamese:
        return False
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
    if _TECH_TOKEN_RE.search(cleaned) or any(w in _TECH_TERMS for w in lowered):
        # Technical phrase ("Docker for the deploy"): only mostly-filler prose
        # is noise.
        return en_hits >= 3 and en_hits / len(lowered) >= 0.5
    return en_hits >= 2

