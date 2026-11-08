"""Can an unaccented ASCII token be a Vietnamese syllable?

Vietnamese syllables are (initial)(medial)(vowel nucleus)(final) with a small,
closed inventory, so a lowercase ASCII token either *could* be Vietnamese typed
without diacritics ("ai", "anh", "hai", "nguoi", "khong") or certainly is not
("docker", "review", "cv", "sql"). TTS normalisation uses this instead of word
lists: tokens that could be Vietnamese are never rewritten (the bilingual G2P
decides), tokens that cannot be are handled as English.

The check is deliberately permissive: a false "could be Vietnamese" only means
the token is left untouched, which is the safe default.
"""

from __future__ import annotations

import re

# Longest first so "ngh" wins over "ng" and "n".
_INITIALS = (
    "ngh", "ng", "gh", "gi", "kh", "nh", "ph", "qu", "th", "tr", "ch",
    "b", "c", "d", "g", "h", "k", "l", "m", "n", "p", "r", "s", "t", "v", "x",
)
# Vowel nuclei incl. medial glide and off-glide, written without diacritics.
_RHYME_VOWELS = (
    "uyeu", "uoi", "uou", "uya", "uye", "uyu", "oai", "oay", "oeo", "uay",
    "ieu", "yeu", "uoi", "uay",
    "ai", "ao", "au", "ay", "eo", "eu", "ia", "ie", "iu", "oa", "oe", "oi",
    "oo", "ua", "ue", "ui", "uo", "uy", "ye", "uu", "ou",
    "a", "e", "i", "o", "u", "y",
)
_FINALS = ("ch", "ng", "nh", "c", "m", "n", "p", "t", "")

_SYLLABLE_RE = re.compile(
    "^(?:%s)?(?:%s)(?:%s)$"
    % (
        "|".join(_INITIALS),
        "|".join(sorted(set(_RHYME_VOWELS), key=len, reverse=True)),
        "|".join(f for f in _FINALS if f),
    )
    + "|^(?:%s)?(?:%s)$"
    % (
        "|".join(_INITIALS),
        "|".join(sorted(set(_RHYME_VOWELS), key=len, reverse=True)),
    )
)
_VOWELS = frozenset("aeiouy")


def could_be_vietnamese_syllable(token: str) -> bool:
    """True if ``token`` (ASCII letters) fits Vietnamese syllable structure."""
    word = (token or "").lower()
    if not word.isascii() or not word.isalpha() or len(word) > 7:
        return False
    return bool(_SYLLABLE_RE.match(word))


def has_no_vowel(token: str) -> bool:
    return not any(c in _VOWELS for c in (token or "").lower())
