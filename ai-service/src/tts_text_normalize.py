"""TTS text normalization for mixed Vietnamese + English interview speech.

VieNeu v3 uses sea-g2p for bilingual code-switching, but unspaced Latin tokens
(CamelCase product names, glued acronyms) are often read as Vietnamese syllables.
This module splits those tokens and applies a small pronunciation lexicon before
synthesis.
"""

from __future__ import annotations

import json
import os
import re
from functools import lru_cache

# CamelCase / PascalCase glued Latin runs (TalentsLens, GitHubActions, …).
_CAMEL_BOUNDARY = re.compile(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
# Standalone Latin words / acronyms inside Vietnamese sentences.
_LATIN_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9+.#/_-]*")

_DEFAULT_LEXICON: dict[str, str] = {
    "TalentsLens": "Talents Lens",
    "talentslens": "Talents Lens",
    "Talents Lens": "Talents Lens",
    "GitHub": "Git Hub",
    "LinkedIn": "Linked In",
    "JavaScript": "Java Script",
    "TypeScript": "Type Script",
    "NestJS": "Nest JS",
    "Next.js": "Next JS",
    "Node.js": "Node JS",
    "Vue.js": "Vue JS",
    "PostgreSQL": "Postgre SQL",
    "MongoDB": "Mongo DB",
    "DevOps": "Dev Ops",
    "CI/CD": "C I C D",
    "API": "A P I",
    "REST": "R E S T",
    "SQL": "S Q L",
    "HR": "H R",
    "AI": "A I",
    "ML": "M L",
}


def _split_camel(token: str) -> str:
    if not token or not _CAMEL_BOUNDARY.search(token):
        return token
    return _CAMEL_BOUNDARY.sub(" ", token)


@lru_cache(maxsize=1)
def _load_lexicon() -> dict[str, str]:
    merged = dict(_DEFAULT_LEXICON)
    raw = os.environ.get("TTS_PRONUNCIATION_LEXICON", "").strip()
    if not raw:
        return merged
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            for key, value in parsed.items():
                if isinstance(key, str) and isinstance(value, str) and key.strip():
                    merged[key.strip()] = value.strip()
            return merged
    except json.JSONDecodeError:
        pass
    for part in raw.split(","):
        item = part.strip()
        if not item:
            continue
        if "=" in item:
            key, value = item.split("=", 1)
            merged[key.strip()] = value.strip()
        else:
            merged[item] = item
    return merged


def _normalize_latin_token(token: str, lexicon: dict[str, str]) -> str:
    if token in lexicon:
        return lexicon[token]
    lowered = token.lower()
    for key, value in lexicon.items():
        if key.lower() == lowered:
            return value
    if token.isupper() and len(token) <= 5:
        # Short acronyms: spell letter-by-letter for clearer EN pronunciation.
        return " ".join(token)
    return _split_camel(token)


def normalize_mixed_language_text(text: str) -> str:
    """Prepare interview TTS text so embedded English terms are spoken correctly."""
    if not text or not text.strip():
        return text
    lexicon = _load_lexicon()

    def repl(match: re.Match[str]) -> str:
        return _normalize_latin_token(match.group(0), lexicon)

    return _LATIN_TOKEN.sub(repl, text)
