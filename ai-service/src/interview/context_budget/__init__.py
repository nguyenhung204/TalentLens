"""Context engineering helpers for live interview LLM prompts.

No LLM calls on the hot path: trim, keyword extract, heuristic summary,
spoken-text clamp, and duplicate-question overlap detection.

Split into focused modules; every previously public name is re-exported here so
``from interview.context_budget import X`` keeps working.
"""

from __future__ import annotations

from .concepts import extract_expected_concepts, sanitize_concepts
from .grounding import scrub_ungrounded_proper_nouns
from .metrics import (
    DUPLICATE_ACCEPTED_ALERT_RATIO,
    DUPLICATE_ALERT_WINDOW_SEC,
    DUPLICATE_AUTO_ROLLBACK_SEC,
    duplicate_question_guard_enabled,
    estimate_prompt_tokens,
    record_main_question,
    reset_duplicate_metrics_for_tests,
    turn_count_bucket,
)
from .overlap import (
    DEFAULT_OVERLAP_THRESHOLD,
    is_duplicate_question,
    overlap_score,
    question_overlap_against_history,
)
from .spoken import (
    DEFAULT_MAX_SPOKEN_WORDS,
    clamp_spoken_text,
    enforce_single_question,
    prepare_spoken_turn,
)
from .trimming import (
    DEFAULT_RECENT_TURNS,
    TurnLike,
    build_covered_topics_hint,
    build_keyword_context,
    format_history_block,
    keywords_from_cv_json,
    merge_compressed_summary,
    trim_recent_turns,
)

__all__ = [
    "DEFAULT_MAX_SPOKEN_WORDS",
    "DEFAULT_OVERLAP_THRESHOLD",
    "DEFAULT_RECENT_TURNS",
    "DUPLICATE_ACCEPTED_ALERT_RATIO",
    "DUPLICATE_ALERT_WINDOW_SEC",
    "DUPLICATE_AUTO_ROLLBACK_SEC",
    "TurnLike",
    "build_covered_topics_hint",
    "build_keyword_context",
    "clamp_spoken_text",
    "duplicate_question_guard_enabled",
    "enforce_single_question",
    "estimate_prompt_tokens",
    "extract_expected_concepts",
    "sanitize_concepts",
    "format_history_block",
    "is_duplicate_question",
    "keywords_from_cv_json",
    "merge_compressed_summary",
    "overlap_score",
    "prepare_spoken_turn",
    "question_overlap_against_history",
    "record_main_question",
    "reset_duplicate_metrics_for_tests",
    "scrub_ungrounded_proper_nouns",
    "trim_recent_turns",
    "turn_count_bucket",
]
