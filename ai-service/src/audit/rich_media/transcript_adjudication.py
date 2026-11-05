"""Conservative LLM selection for conflicting live and offline transcripts."""

from __future__ import annotations

import os
import re
import json
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache
from typing import Any

import requests

_TOKEN = re.compile(r"[\w+#.-]+", re.UNICODE)
_MARKETING = re.compile(r"\b(?:subscribe|video|like\s*(?:and|&)\s*share)\b", re.I)


@dataclass(frozen=True)
class TranscriptDecision:
    text: str
    source: str
    confidence: float
    mode: str = "bounded_glossary_repair"


def _tokens(text: str) -> list[str]:
    return _TOKEN.findall((text or "").casefold())


def _is_conservative_repair(base: str, proposed: str, glossary: str) -> bool:
    """Allow only up to three one-for-one replacements from supplied context."""
    before, after = _tokens(base), _tokens(proposed)
    if before == after:
        return True
    allowed = set(_tokens(glossary))
    replacements = 0
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, before, after).get_opcodes():
        if tag == "equal":
            continue
        if tag != "replace" or (i2 - i1) != (j2 - j1):
            return False
        replacements += j2 - j1
        if replacements > 3 or any(token not in allowed for token in after[j1:j2]):
            return False
    return True


@lru_cache(maxsize=1)
def _client() -> Any | None:
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if not key:
        return None
    return _GroqJSONClient(
        api_key=key,
        model=(
            os.environ.get("RICH_MEDIA_ADJUDICATION_MODEL")
            or os.environ.get("GROQ_MODEL")
            or "openai/gpt-oss-20b"
        ),
        base_url=os.environ.get("GROQ_BASE_URL", "https://api.groq.com/openai/v1"),
        timeout=float(os.environ.get("RICH_MEDIA_ADJUDICATION_TIMEOUT", "12")),
    )


class _GroqJSONClient:
    def __init__(self, *, api_key: str, model: str, base_url: str, timeout: float) -> None:
        self._api_key, self._model = api_key, model
        self._url = f"{base_url.rstrip('/')}/chat/completions"
        self._timeout = timeout

    def generate_json(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int,
    ) -> dict[str, Any]:
        response = requests.post(
            self._url,
            headers={"Authorization": f"Bearer {self._api_key}"},
            json={
                "model": self._model,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                "temperature": temperature,
                "max_tokens": max_tokens,
                "response_format": {"type": "json_object"},
            },
            timeout=self._timeout,
        )
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
        return json.loads(content)


def adjudicate_transcript(
    *,
    live: str,
    offline: str,
    question: str,
    candidate_name: str,
    cv_and_jd_context: str,
) -> TranscriptDecision | None:
    """Choose an evidenced candidate or repair only glossary-backed terms.

    The model never receives permission to reconstruct missing sentences.  A
    proposed rewrite must be the selected candidate verbatim or a bounded token
    repair whose replacement terms already occur in question/CV/JD context.
    """
    if os.environ.get("RICH_MEDIA_LLM_ADJUDICATION", "true").lower() not in {
        "1", "true", "yes"
    }:
        return None
    if not live.strip() or not offline.strip() or _tokens(live) == _tokens(offline):
        return None
    client = _client()
    if client is None:
        return None

    glossary = "\n".join(
        part for part in (candidate_name, question, cv_and_jd_context[:1400]) if part
    )
    try:
        raw = client.generate_json(
            system_prompt=(
                "You are an ASR adjudicator. Select only LIVE or OFFLINE. Never "
                "invent, summarize, add, or remove a sentence. You may correct at "
                "most three garbled terms only when the replacement appears verbatim "
                "in the supplied glossary. Return JSON: selected ('live'|'offline'), "
                "text, confidence (0..1)."
            ),
            user_prompt=(
                f"LIVE:\n{live[:1800]}\n\nOFFLINE:\n{offline[:1800]}\n\n"
                f"GLOSSARY (prior only, not evidence):\n{glossary[:2200]}"
            ),
            temperature=0.0,
            max_tokens=500,
        )
        selected = str(raw.get("selected", "")).strip().lower()
        proposed = str(raw.get("text", "")).strip()
        confidence = float(raw.get("confidence", 0))
    except Exception:
        return None
    if selected not in {"live", "offline"} or not 0.80 <= confidence <= 1.0:
        return None
    base = live.strip() if selected == "live" else offline.strip()
    if selected == "offline" and _MARKETING.search(base):
        return None
    if not proposed or not _is_conservative_repair(base, proposed, glossary):
        return None
    return TranscriptDecision(
        text=proposed,
        source="llm_adjudicated" if _tokens(proposed) != _tokens(base) else selected,
        confidence=confidence,
    )
