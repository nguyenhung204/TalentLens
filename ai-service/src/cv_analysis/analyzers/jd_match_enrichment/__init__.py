"""Deterministic (non-LLM) enrichment for JD match results.

Package split of the former ``jd_match_enrichment.py``; every name (including the
private helpers that tests import) is re-exported so old imports keep working.
"""

from __future__ import annotations

from .assemble import enrich_deterministic
from .evidence import (
    _ABSENCE_EVIDENCE,
    _WEAK_EVIDENCE,
    _clear_absence_evidence,
    _clip_quote,
    _find_best_quote,
    _is_weak_evidence,
    _normalize_quote_fragment,
    _quote_grounded_in_cv,
    _quote_specificity,
    _upgrade_skill_evidence,
)
from .lookup import _active_skill_lookup, _skill_lookup_var
from .narrative import (
    _align_gap_narratives,
    _align_summary_from_skills,
    _gap_names_in_text,
)
from .skill_match import (
    _canonical_skill_id,
    _entry_matches,
    _first_needle_index,
    _needle_regex,
    _skill_lists_overlap,
    _skill_needles,
)
from .status import (
    _ensure_jd_skills_in_details,
    _is_skills_only_thin,
    _missing_status_for,
    _rebuild_skill_frequencies,
    _reconcile_skill_statuses,
)

__all__ = [
    "enrich_deterministic",
    "_ABSENCE_EVIDENCE",
    "_WEAK_EVIDENCE",
    "_active_skill_lookup",
    "_align_gap_narratives",
    "_align_summary_from_skills",
    "_canonical_skill_id",
    "_clear_absence_evidence",
    "_clip_quote",
    "_ensure_jd_skills_in_details",
    "_entry_matches",
    "_find_best_quote",
    "_first_needle_index",
    "_gap_names_in_text",
    "_is_skills_only_thin",
    "_is_weak_evidence",
    "_missing_status_for",
    "_needle_regex",
    "_normalize_quote_fragment",
    "_quote_grounded_in_cv",
    "_quote_specificity",
    "_rebuild_skill_frequencies",
    "_reconcile_skill_statuses",
    "_skill_lists_overlap",
    "_skill_lookup_var",
    "_skill_needles",
    "_upgrade_skill_evidence",
]
