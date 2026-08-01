"""Shared session canary bucketing (must match api-gateway TypeScript).

Algorithm (locked):
  bucket = int(sha256(utf8(session_id + ":" + salt)).hexdigest(), 16) % 100
  in_canary = bucket < percent
"""

from __future__ import annotations

import hashlib
import os


def canary_bucket(session_id: str, salt: str) -> int:
    """Return 0..99 bucket for session_id + salt (UTF-8 SHA-256 hex → int)."""
    payload = f"{session_id}:{salt}".encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    return int(digest, 16) % 100


def in_canary(
    session_id: str,
    *,
    percent: int | None = None,
    salt: str | None = None,
) -> bool:
    """Whether session is in the canary cohort for the given percent (0–100)."""
    if salt is None:
        salt = os.getenv("CANARY_SESSION_SALT", "talentlens-canary-v1")
    if percent is None:
        try:
            percent = int(os.getenv("CANARY_PERCENT", "100"))
        except ValueError:
            percent = 100
    percent = max(0, min(100, int(percent)))
    if percent >= 100:
        return True
    if percent <= 0:
        return False
    return canary_bucket(session_id, salt) < percent


def context_budget_enabled_for_session(session_id: str) -> bool:
    """Feature flag: CONTEXT_BUDGET_ENABLED + optional canary percent."""
    raw = (os.getenv("CONTEXT_BUDGET_ENABLED", "true") or "").strip().lower()
    if raw in ("0", "false", "off", "no"):
        return False
    try:
        percent = int(os.getenv("CONTEXT_BUDGET_CANARY_PERCENT", "100"))
    except ValueError:
        percent = 100
    return in_canary(session_id, percent=percent)
