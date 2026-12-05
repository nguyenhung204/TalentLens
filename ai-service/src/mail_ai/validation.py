"""Input and output validation for Mail AI proposals."""

from __future__ import annotations

import re
from typing import Any

MAX_PROMPT = 2_000
MAX_SUBJECT = 998
MAX_BODY = 100_000
MAX_HTML = 100_000
MAX_CONTEXT = 4_000

_FORBIDDEN_HTML = re.compile(
    r"<\/?(?:script|iframe|object|embed|base|form|meta|link)\b[^>]*>"
    r"|\son\w+\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s>]+)"
    r"|\s(?:href|src|action)\s*=\s*(?:\"\s*(?:javascript|data):[^\"]*\""
    r"|'\s*(?:javascript|data):[^']*'|\s*(?:javascript|data):[^\s>]*)",
    re.I,
)
_EXTERNAL_RESOURCE = re.compile(
    r"(?:@import|\b(?:href|src|action)\s*=|\burl\s*\()\s*[\"']?\s*(?:https?:|//)",
    re.I,
)
_VARIABLE = re.compile(r"\{\{[^{}]+\}\}")

# These variables must always appear in the body regardless of what the AI does.
# Removing any of them breaks the invite email.
REQUIRED_BODY_VARS = {
    "{{interview_url}}",    # the interview link — mandatory
    "{{candidate_name}}",   # personalisation
    "{{organization_name}}",# company name
    "{{campaign_title}}",   # job position
}


def validate_text(value: Any, field: str, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f"Invalid {field}")
    return value.strip()


def validate_language(language: str) -> None:
    if language not in {"en", "vi"}:
        raise ValueError("Unsupported language")


def missing_required_vars(body: str, source_body: str) -> list[str]:
    """Required variables the source body had and ``body`` lost (stable order)."""
    return sorted(v for v in REQUIRED_BODY_VARS if v in source_body and v not in body)


def validate_content_result(payload: Any, fallback_subject: str, fallback_body: str) -> tuple[str, str]:
    if not isinstance(payload, dict):
        raise ValueError("Invalid content response")
    subject, body = payload.get("subject"), payload.get("body")
    subject = validate_text(subject, "subject", MAX_SUBJECT)
    body = validate_text(body, "body", MAX_BODY)
    # Hard-required body variables — always enforced regardless of what the AI
    # returns.  Only checked when the variable was present in the source so that
    # a freshly-generated draft (with an empty source) is not over-constrained.
    missing = missing_required_vars(body, fallback_body)
    if missing:
        raise ValueError(f"Generated content removed a required variable: {', '.join(missing)}")
    return subject, body


def validate_design_result(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Invalid design response")
    result = _FORBIDDEN_HTML.sub("", value).strip()
    if _EXTERNAL_RESOURCE.search(result):
        raise ValueError("External mail resources are not allowed")
    if not result or len(result) > MAX_HTML or "{{content_body}}" not in result:
        raise ValueError("Invalid mail design")
    return result
