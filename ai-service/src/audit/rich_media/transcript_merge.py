"""Semantic merge of the live and offline ASR transcripts of one answer.

Live streaming ASR and offline full-audio ASR each get parts of an answer
wrong or miss them. An LLM may combine both into one readable transcript, but
only inside a deterministic envelope: the merged text must keep every sentence
either version had and may only use words found in the two versions or the
interview glossary (plus near-spellings of them). Anything else is rejected and
the caller falls back to choosing one of the two original texts.
"""

from __future__ import annotations

import os
import re
from difflib import SequenceMatcher

from .offline_transcription import (
    _MARKETING,
    _SENTENCE_BREAK,
    _TOKEN,
    drops_live_sentence,
    normalize_transcript,
    offline_is_plausible,
    token_count,
)
from .transcript_adjudication import TranscriptDecision, _client

_MIN_CONFIDENCE = 0.80
# A word absent from both versions is accepted only as a spelling variant of one
# that is present (e.g. "kubernetis" -> "kubernetes").
_SPELLING_SIMILARITY = 0.8
_MERGE_SENTENCE_COVERAGE = 0.5
_MIN_AGREED_KEPT = 0.9
_HAS_DIGIT = re.compile(r"\d")
_NUMBER = re.compile(r"\d+(?:[.,]\d+)*")


def _tokens(text: str) -> list[str]:
    return [t for t in _TOKEN.split(normalize_transcript(text)) if len(t) > 1]


def _dropped_sentences(source: str, merged: str) -> list[str]:
    """Sentences of ``source`` that ``merged`` lost (same rule as ``drops_live_sentence``)."""
    return [
        sentence.strip()
        for sentence in _SENTENCE_BREAK.split(source or "")
        if sentence.strip() and drops_live_sentence(sentence, merged, _MERGE_SENTENCE_COVERAGE)
    ]


def _invents_content(live: str, offline: str, merged: str, glossary: str) -> bool:
    """True when ``merged`` holds marketing text, extra length, or words/numbers from nowhere."""
    if _MARKETING.search(merged) or token_count(merged) > token_count(live) + token_count(offline):
        return True
    # Numbers (years, team sizes, versions) must come from a version, even one digit long.
    if set(_NUMBER.findall(merged)) - set(_NUMBER.findall(live + " " + offline)):
        return True
    source = set(_tokens(live)) | set(_tokens(offline))
    allowed = source | set(_tokens(glossary))
    for token in _tokens(merged):
        if token in allowed:
            continue
        if _HAS_DIGIT.search(token):
            return True  # numbers (years, counts, versions) are never invented
        if not any(
            SequenceMatcher(None, token, known).ratio() >= _SPELLING_SIMILARITY
            for known in source
        ):
            return True
    return False


def _loses_agreed_words(live: str, offline: str, merged: str) -> bool:
    # Every word both ASR passes agree on is reliable and must survive.
    agreed = set(_tokens(live)) & set(_tokens(offline))
    return bool(agreed) and len(agreed & set(_tokens(merged))) / len(agreed) < _MIN_AGREED_KEPT


def is_faithful_merge(live: str, offline: str, merged: str, glossary: str = "") -> bool:
    """True when ``merged`` loses nothing from either version and invents nothing."""
    merged = (merged or "").strip()
    if not merged:
        return False
    # A sentence of either version must not vanish (garbled words inside it may
    # be replaced, hence the lower bar than when choosing between two versions).
    if _dropped_sentences(live, merged) or _dropped_sentences(offline, merged):
        return False
    return not _loses_agreed_words(live, offline, merged) and not _invents_content(
        live, offline, merged, glossary
    )


def _repair_note(live: str, offline: str, merged: str, glossary: str) -> str | None:
    """Missing sentences to hand back to the LLM, or None when a repair round is not allowed.

    A repair is offered only when the draft failed solely by dropping sentences;
    invented words/numbers are fabrication and are never retried.
    """
    if _invents_content(live, offline, merged, glossary):
        return None
    missing = _dropped_sentences(live, merged) + _dropped_sentences(offline, merged)
    return "\n".join(f"- {sentence}" for sentence in dict.fromkeys(missing)) or None


_SYSTEM_PROMPT = (
    "You reconcile two automatic transcripts of ONE answer given by the same "
    "interview candidate: LIVE (streaming ASR) and OFFLINE (full-audio ASR). "
    "Produce the single most faithful, readable transcript. Rules: keep every "
    "sentence that appears in either version (a sentence present in both is "
    "kept once, in natural order). A sentence found in only ONE version is still "
    "something the candidate really said (ASR often misses the start or end of "
    "an answer), so keep it; OFFLINE is not more correct about content, it is only "
    "usually more accurate about technical terms. Where the versions disagree, "
    "choose the wording that makes sense for the question, or repair an obviously "
    "misheard or garbled term using wording that appears in either version or "
    "in the glossary; fix punctuation, casing and spacing. Never summarize, "
    "paraphrase, translate, add information, answer the question, or invent "
    "names, numbers or terms. Keep the candidate's language. Return JSON: "
    "text, confidence (0..1)."
)


def merge_transcripts(
    *,
    live: str,
    offline: str,
    question: str,
    candidate_name: str,
    cv_and_jd_context: str,
) -> TranscriptDecision | None:
    """Return one reconciled transcript, or None to keep the caller's fallback."""
    if os.environ.get("RICH_MEDIA_LLM_MERGE", "true").lower() not in {"1", "true", "yes"}:
        return None
    live, offline = (live or "").strip(), (offline or "").strip()
    if not live or not offline or _tokens(live) == _tokens(offline):
        return None
    if not offline_is_plausible(live, offline):
        return None
    client = _client()
    if client is None:
        return None

    glossary = "\n".join(
        part for part in (candidate_name, question, cv_and_jd_context[:1400]) if part
    )
    user_prompt = (
        f"QUESTION:\n{question[:600]}\n\nLIVE:\n{live[:2400]}\n\n"
        f"OFFLINE:\n{offline[:2400]}\n\n"
        f"GLOSSARY (prior only, not evidence):\n{glossary[:2200]}"
    )

    def ask(prompt: str) -> tuple[str, float]:
        raw = client.generate_json(
            system_prompt=_SYSTEM_PROMPT,
            user_prompt=prompt,
            temperature=0.0,
            max_tokens=900,
        )
        return str(raw.get("text", "")).strip(), float(raw.get("confidence", 0))

    try:
        text, confidence = ask(user_prompt)
        if _MIN_CONFIDENCE <= confidence <= 1.0:
            note = _repair_note(live, offline, text, glossary)
            if note and not is_faithful_merge(live, offline, text, glossary):
                # One repair round: the draft only lost sentences the candidate said.
                text, confidence = ask(
                    f"{user_prompt}\n\nYour previous answer dropped these sentences:\n"
                    f"{note}\nReturn the complete transcript again, including these "
                    "sentences, while still repairing garbled terms."
                )
    except Exception:
        return None
    if not _MIN_CONFIDENCE <= confidence <= 1.0:
        return None
    if not is_faithful_merge(live, offline, text, glossary):
        return None
    return TranscriptDecision(
        text=text,
        source="llm_adjudicated",
        confidence=confidence,
        mode="semantic_merge",
    )
