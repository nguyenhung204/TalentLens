"""TTS text normalization for mixed Vietnamese + English interview speech.

VieNeu v3.3.0 uses sea-g2p for bilingual code-switching, handling En–Vi
mixed sentences natively in one inference pass.  This module still normalises
glued tokens (CamelCase, acronyms) so sea-g2p sees clean word boundaries and
switches to English G2P correctly.
"""

from __future__ import annotations

# This module is intentionally provider-neutral; engines consume its output.

import json
import re

from infrastructure.settings import cfg

from .vi_syllable import could_be_vietnamese_syllable, has_no_vowel

# CamelCase / PascalCase glued Latin runs (TalentsLens, GitHubActions, …).
_CAMEL_BOUNDARY = re.compile(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
# Standalone Latin words / acronyms inside Vietnamese sentences. The lookarounds
# reject ASCII runs glued to any other letter, so the "ng" of "người" or the
# "tr" of "trợ" (Vietnamese letters with diacritics are not ASCII) are left alone.
_LATIN_TOKEN = re.compile(r"(?<![^\W\d_])[A-Za-z][A-Za-z0-9+.#/_-]*(?![^\W\d_])")

_DEFAULT_LEXICON: dict[str, str] = {
    # ── Product / Brand names ────────────────────────────────────────────────
    "TalentsLens": "Talents Lens",
    "talentslens": "Talents Lens",
    "Talents Lens": "Talents Lens",
    "GitHub": "Git Hub",
    "GitLab": "Git Lab",
    "LinkedIn": "Linked In",
    "YouTube": "You Tube",
    "Figma": "Figma",
    "Jira": "Jira",
    "Confluence": "Confluence",
    "Slack": "Slack",
    "Notion": "Notion",
    # ── Languages & Frameworks ───────────────────────────────────────────────
    "JavaScript": "Java Script",
    "TypeScript": "Type Script",
    "NestJS": "Nest JS",
    "Next.js": "Next JS",
    "Node.js": "Node JS",
    "Vue.js": "Vue JS",
    "Nuxt.js": "Nuxt JS",
    "Express.js": "Express JS",
    "React": "React",
    "ReactNative": "React Native",
    "Angular": "Angular",
    "Svelte": "Svelte",
    "FastAPI": "Fast API",
    "Django": "Django",
    "Flask": "Flask",
    "SpringBoot": "Spring Boot",
    "Golang": "Go lang",
    "Kotlin": "Kotlin",
    "Rust": "Rust",
    # ── Databases ────────────────────────────────────────────────────────────
    "PostgreSQL": "Postgre SQL",
    "MongoDB": "Mongo DB",
    "MySQL": "My SQL",
    "SQLite": "S Q L ite",
    "Redis": "Redis",
    "Elasticsearch": "Elastic search",
    "Cassandra": "Cassandra",
    "DynamoDB": "Dynamo DB",
    "Firestore": "Fire store",
    "Supabase": "Supa base",
    # ── DevOps / Infra ───────────────────────────────────────────────────────
    "Docker": "Docker",
    "Kubernetes": "Kubernetes",
    "K8s": "Kubernetes",
    "Terraform": "Terraform",
    "Ansible": "Ansible",
    "Jenkins": "Jenkins",
    "ArgoCD": "Argo C D",
    "GitOps": "Git Ops",
    "DevOps": "Dev Ops",
    "CI/CD": "C I C D",
    "CICD": "C I C D",
    # ── Cloud ────────────────────────────────────────────────────────────────
    "AWS": "A W S",
    "GCP": "G C P",
    "Azure": "Azure",
    "S3": "S 3",
    "EC2": "E C 2",
    "ECS": "E C S",
    "EKS": "E K S",
    "Lambda": "Lambda",
    "CloudFront": "Cloud Front",
    "Cloudflare": "Cloud flare",
    # ── Concepts & Acronyms ──────────────────────────────────────────────────
    "API": "A P I",
    "REST": "R E S T",
    "GraphQL": "Graph QL",
    "gRPC": "G R P C",
    "SQL": "S Q L",
    "NoSQL": "No SQL",
    "ORM": "O R M",
    "JWT": "J W T",
    "OAuth": "O Auth",
    "SSO": "S S O",
    "MFA": "M F A",
    "RBAC": "R B A C",
    "CORS": "C O R S",
    "CDN": "C D N",
    "DNS": "D N S",
    "HTTP": "H T T P",
    "HTTPS": "H T T P S",
    "WebSocket": "Web Socket",
    "WebRTC": "Web R T C",
    "SPA": "S P A",
    "SSR": "S S R",
    "CSR": "C S R",
    "PWA": "P W A",
    "MVP": "M V P",
    "MVC": "M V C",
    "SOLID": "S O L I D",
    "DDD": "D D D",
    "TDD": "T D D",
    "BDD": "B D D",
    "OOP": "O O P",
    "FP": "F P",
    "HR": "H R",
    "AI": "A I",
    "ML": "M L",
    "LLM": "L L M",
    "NLP": "N L P",
    "CV": "C V",
    "UI": "U I",
    "UX": "U X",
    "PR": "P R",
    "SLA": "S L A",
    "KPI": "K P I",
    "OKR": "O K R",
    # ── Keep as-is (sea-g2p handles English pronunciation correctly) ──────────
    "Python": "Python",
    "Java": "Java",
    "Kafka": "Kafka",
    "RabbitMQ": "Rabbit M Q",
    "Nginx": "Nginx",
    "Linux": "Linux",
    "Ubuntu": "Ubuntu",
    "Debian": "Debian",
}


def _split_camel(token: str) -> str:
    if not token or not _CAMEL_BOUNDARY.search(token):
        return token
    return _CAMEL_BOUNDARY.sub(" ", token)


def _load_lexicon() -> dict[str, str]:
    merged = dict(_DEFAULT_LEXICON)
    raw = cfg.get("tts.pronunciation_lexicon", "").strip()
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
    if not token.isupper() and could_be_vietnamese_syllable(token):
        # Unaccented Vietnamese ("ai", "Anh", "hai"): never rewrite it — the
        # bilingual G2P reads it; no lexicon entry may turn it into English.
        return token
    if token in lexicon:
        return lexicon[token]
    lowered = token.lower()
    if token.islower() and has_no_vowel(token) and len(token) <= 5:
        # Lowercase acronym (cv, hr, sql, dns): no vowel, so not a Vietnamese
        # syllable nor a pronounceable English word — spell it out.
        return " ".join(token.upper())
    for key, value in lexicon.items():
        # All-caps keys are acronyms and match only as written: lowercase or
        # TitleCase "ai"/"Ai" is the Vietnamese word "who", not "A I".
        if key.isupper() or any(c.isdigit() for c in key):
            continue
        if key.lower() == lowered:
            return value
    if token.isupper() and len(token) <= 5:
        # Short acronyms: spell letter-by-letter for clearer EN pronunciation.
        return " ".join(token)
    return _split_camel(token)


# Sentence-final punct + whitespace → professional pause (em dash keeps pitch).
# Only matches when the period is followed by space, so "Node.js" is untouched
# if it survives the lexicon (it is rewritten to "Node JS" first).
_PAUSE_AFTER = re.compile(r"([.?!])(\s+)")
_EM_DASH_PAUSE = " — "


def insert_phrase_pauses(text: str) -> str:
    """Insert an em-dash pause after sentence punctuation (HR pacing).

    Ellipsis is avoided: many TTS models drop pitch on ``...`` (hesitation).
    Em dash keeps tone while marking a professional beat.
    """
    if not text or not text.strip():
        return text

    def repl(match: re.Match[str]) -> str:
        punct, space = match.group(1), match.group(2)
        following = text[match.end() :]
        trimmed = (space + following).lstrip()
        if trimmed.startswith("—") or trimmed.startswith("–") or trimmed.startswith("..."):
            return match.group(0)
        return punct + _EM_DASH_PAUSE

    return _PAUSE_AFTER.sub(repl, text)


def normalize_mixed_language_text(text: str) -> str:
    """Prepare interview TTS text so embedded English terms are spoken correctly."""
    if not text or not text.strip():
        return text
    lexicon = _load_lexicon()

    def repl(match: re.Match[str]) -> str:
        # Sentence punctuation glued to the token ("gRPC.") is not part of it.
        token = match.group(0)
        core = token.rstrip("./_-")
        return _normalize_latin_token(core, lexicon) + token[len(core):]

    normalized = _LATIN_TOKEN.sub(repl, text)
    # Em-dash beats are opt-in: a generative TTS (VieNeu) can voice "—" as an odd
    # sound or a stall mid-utterance. Sentence punctuation already gives a pause.
    if cfg.get("tts.em_dash_pauses", "false").strip().lower() in ("1", "true", "yes"):
        return insert_phrase_pauses(normalized)
    return normalized
