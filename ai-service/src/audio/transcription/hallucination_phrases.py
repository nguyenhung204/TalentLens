"""Named hallucination / non-speech phrase lists and their normalized matching.

Split from :mod:`audio.transcription.hypothesis` (data vs. filter logic).
Whisper invents these on silence, room noise or prompt echo; the per-language
blocklists below are matched after normalization (NFC, casefold, punctuation
and whitespace collapsed), as a whole utterance or as a contained phrase.
"""

from __future__ import annotations

import re
import unicodedata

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



# Language-specific subtitle / video-outro hallucinations (named constants;
# extend from production silence samples). Matched as normalized substrings,
# so keep every entry distinctive (≥ 3 words) — never a phrase a candidate
# could plausibly say inside a real answer.
HALLUCINATION_PHRASES_VI: tuple[str, ...] = (
    "cảm ơn các bạn đã xem",
    "cảm ơn các bạn đã theo dõi",
    "cảm ơn các bạn đã lắng nghe video",
    "hãy subscribe cho kênh",
    "hãy đăng ký kênh",
    "đăng ký kênh để ủng hộ",
    "nhớ đăng ký kênh",
    "đăng ký kênh để nhận",
    "nhận thêm nhiều video",
    "nhớ like và subscribe",
    "like share và subscribe",
    "không bỏ lỡ những video",
    "hẹn gặp lại các bạn trong những video tiếp theo",
    "phụ đề được thực hiện bởi",
    "phụ đề bởi cộng đồng",
    "ghiền mì gõ",
)
HALLUCINATION_PHRASES_EN: tuple[str, ...] = (
    "thank you for watching",
    "thanks for watching",
    "please subscribe to my channel",
    "don't forget to subscribe",
    "like and subscribe",
    "subtitles by",
    "subtitles by the amara.org community",
    "captions by",
    "transcribed by",
    "see you in the next video",
)
HALLUCINATION_PHRASES_BY_LANGUAGE: dict[str, tuple[str, ...]] = {
    "vi": HALLUCINATION_PHRASES_VI,
    "en": HALLUCINATION_PHRASES_EN,
}


def normalize_phrase(text: str) -> str:
    """NFC + casefold, punctuation → space, whitespace collapsed."""
    cleaned = unicodedata.normalize("NFC", text or "").casefold()
    cleaned = re.sub(r"[^\w\s'.]+", " ", cleaned, flags=re.UNICODE)
    cleaned = re.sub(r"(?<!\w)\.|\.(?!\w)", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


_NORMALIZED_BLOCKLIST: dict[str, tuple[str, ...]] = {
    lang: tuple(normalize_phrase(p) for p in phrases)
    for lang, phrases in HALLUCINATION_PHRASES_BY_LANGUAGE.items()
}


def is_hallucination_phrase(text: str, language: str | None = None) -> bool:
    """True when ``text`` contains a known subtitle/outro hallucination.

    ``language`` narrows the list (``vi``/``en``); None checks every language
    (Whisper emits English credits under a Vietnamese lock and vice versa).
    """
    folded = normalize_phrase(text)
    if not folded:
        return False
    langs = (
        [language] if language in _NORMALIZED_BLOCKLIST else list(_NORMALIZED_BLOCKLIST)
    )
    padded = f" {folded} "
    return any(
        f" {phrase} " in padded
        for lang in langs
        for phrase in _NORMALIZED_BLOCKLIST[lang]
    )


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

_VI_DIACRITIC_RE = re.compile(
    r"[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]",
    re.IGNORECASE,
)
