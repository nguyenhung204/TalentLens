"""Generator → Critic → Revise loop for async interview evaluation / summary.

Realtime voice path must NEVER call this module.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Callable

from cv_analysis.llm_client.prompt_safety import UNTRUSTED_DATA_NOTICE

from .models import (
    EvaluationResultModel,
    SessionSummaryModel,
    sanitize_critic_notes,
)

logger = logging.getLogger(__name__)

CRITIC_EVAL_SYSTEM = """You are a strict HR evaluation critic. Review the draft evaluation
JSON against the job competencies and question. Reply ONLY with JSON:
{"pass": true|false, "notes": "short meta critique, do NOT quote the candidate answer"}
Fail if scoring is too lenient, lacks evidence, or expected_answer_fit is inconsistent.
"""

CRITIC_SUMMARY_SYSTEM = """You are a strict HR summary critic. Review the draft session
summary JSON. Reply ONLY with JSON:
{"pass": true|false, "notes": "short meta critique, do NOT quote candidate answers"}
Fail if overall_score is inflated or summary lacks grounding.
"""

REVISE_EVAL_SYSTEM = """Revise the draft evaluation using the critic notes. Keep the same
JSON schema. Do not invent competencies not in context. Return ONLY valid JSON evaluation.
"""

REVISE_SUMMARY_SYSTEM = """Revise the draft session summary using the critic notes. Keep the
same JSON schema. Return ONLY valid JSON summary.
"""

# The critic / revise passes read the same user prompt (with candidate data
# blocks) as the generator, so they carry the same untrusted-data rule.
CRITIC_EVAL_SYSTEM = f"{CRITIC_EVAL_SYSTEM}\n{UNTRUSTED_DATA_NOTICE}\n"
CRITIC_SUMMARY_SYSTEM = f"{CRITIC_SUMMARY_SYSTEM}\n{UNTRUSTED_DATA_NOTICE}\n"
REVISE_EVAL_SYSTEM = f"{REVISE_EVAL_SYSTEM}\n{UNTRUSTED_DATA_NOTICE}\n"
REVISE_SUMMARY_SYSTEM = f"{REVISE_SUMMARY_SYSTEM}\n{UNTRUSTED_DATA_NOTICE}\n"


def eval_critic_enabled() -> bool:
    raw = (os.getenv("EVAL_CRITIC_ENABLED", "true") or "").strip().lower()
    return raw not in ("0", "false", "off", "no")


def _parse_critic(raw: dict[str, Any]) -> tuple[bool, str]:
    """Parse critic JSON. Missing pass/passed → treat as fail (no soft fail-open)."""
    if not isinstance(raw, dict) or not raw:
        return False, "empty_critic_response"
    if "pass" not in raw and "passed" not in raw:
        return False, str(raw.get("notes") or raw.get("reason") or "missing_pass_field")
    passed = bool(raw.get("pass", raw.get("passed")))
    notes = str(raw.get("notes") or raw.get("reason") or "").strip()
    return passed, notes


def run_evaluation_loop(
    *,
    draft: dict[str, Any],
    generate_json: Callable[..., dict[str, Any]],
    critic_user_prompt: str,
    revise_user_prompt: str,
    answer_text: str = "",
) -> EvaluationResultModel:
    """One critic pass; on reject revise once; still-fail → needs_human_review."""
    model = EvaluationResultModel.model_validate(draft)
    if not eval_critic_enabled():
        return model

    try:
        critic_raw = generate_json(
            system_prompt=CRITIC_EVAL_SYSTEM,
            user_prompt=critic_user_prompt
            + "\n\nDraft JSON:\n"
            + model.model_dump_json(),
            temperature=0.0,
            max_tokens=512,
        )
        passed, notes = _parse_critic(critic_raw if isinstance(critic_raw, dict) else {})
    except Exception as exc:  # noqa: BLE001
        logger.warning("eval critic failed; flagging for human review: %s", exc)
        model.critic_passed = False
        model.needs_human_review = True
        model.critic_notes = sanitize_critic_notes(f"critic_error:{exc}", answer_text)
        return model

    notes = sanitize_critic_notes(notes, answer_text)
    if passed:
        model.critic_passed = True
        model.critic_notes = notes
        model.needs_human_review = False
        return model

    # Revise once
    try:
        revised = generate_json(
            system_prompt=REVISE_EVAL_SYSTEM,
            user_prompt=revise_user_prompt
            + f"\n\nCritic notes: {notes}\n\nDraft JSON:\n"
            + model.model_dump_json(),
            temperature=0.0,
            max_tokens=4096,
        )
        model = EvaluationResultModel.model_validate(revised)
    except Exception as exc:  # noqa: BLE001
        logger.warning("eval revise invalid; fallback original + review flag: %s", exc)
        model.critic_passed = False
        model.critic_notes = sanitize_critic_notes(
            notes or f"revise_invalid:{exc}", answer_text
        )
        model.needs_human_review = True
        return model

    # Recheck critic once (no further revise)
    try:
        critic2 = generate_json(
            system_prompt=CRITIC_EVAL_SYSTEM,
            user_prompt=critic_user_prompt
            + "\n\nDraft JSON:\n"
            + model.model_dump_json(),
            temperature=0.0,
            max_tokens=512,
        )
        passed2, notes2 = _parse_critic(critic2 if isinstance(critic2, dict) else {})
        notes2 = sanitize_critic_notes(notes2, answer_text)
    except Exception:
        passed2, notes2 = False, notes

    model.critic_passed = passed2
    model.critic_notes = notes2 or notes
    model.needs_human_review = not passed2
    return model


def run_summary_loop(
    *,
    draft: dict[str, Any],
    generate_json: Callable[..., dict[str, Any]],
    critic_user_prompt: str,
    revise_user_prompt: str,
) -> SessionSummaryModel:
    model = SessionSummaryModel.model_validate(draft)
    if not eval_critic_enabled():
        return model

    try:
        critic_raw = generate_json(
            system_prompt=CRITIC_SUMMARY_SYSTEM,
            user_prompt=critic_user_prompt
            + "\n\nDraft JSON:\n"
            + model.model_dump_json(),
            temperature=0.0,
            max_tokens=512,
        )
        passed, notes = _parse_critic(critic_raw if isinstance(critic_raw, dict) else {})
    except Exception as exc:  # noqa: BLE001
        logger.warning("summary critic failed; flagging for human review: %s", exc)
        model.critic_passed = False
        model.needs_human_review = True
        model.critic_notes = sanitize_critic_notes(f"critic_error:{exc}", "")
        return model

    notes = sanitize_critic_notes(notes, "")
    if passed:
        model.critic_passed = True
        model.critic_notes = notes
        return model

    try:
        revised = generate_json(
            system_prompt=REVISE_SUMMARY_SYSTEM,
            user_prompt=revise_user_prompt
            + f"\n\nCritic notes: {notes}\n\nDraft JSON:\n"
            + model.model_dump_json(),
            temperature=0.0,
            max_tokens=4096,
        )
        model = SessionSummaryModel.model_validate(revised)
    except Exception as exc:  # noqa: BLE001
        model.critic_passed = False
        model.critic_notes = sanitize_critic_notes(notes or str(exc), "")
        model.needs_human_review = True
        return model

    try:
        critic2 = generate_json(
            system_prompt=CRITIC_SUMMARY_SYSTEM,
            user_prompt=critic_user_prompt
            + "\n\nDraft JSON:\n"
            + model.model_dump_json(),
            temperature=0.0,
            max_tokens=512,
        )
        passed2, notes2 = _parse_critic(critic2 if isinstance(critic2, dict) else {})
        notes2 = sanitize_critic_notes(notes2, "")
    except Exception:
        passed2, notes2 = False, notes

    model.critic_passed = passed2
    model.critic_notes = notes2 or notes
    model.needs_human_review = not passed2
    return model
