"""Call-scoped / lazy SkillLookup resolution for JD match enrichment."""

from __future__ import annotations

from contextvars import ContextVar
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ...skill_graph.lookup import SkillLookup


# Injected SkillLookup for the current enrich_deterministic call (tests / DI).
_skill_lookup_var: ContextVar["SkillLookup | None"] = ContextVar(
    "jd_match_skill_lookup",
    default=None,
)
_default_skill_lookup: "SkillLookup | None" = None


def _active_skill_lookup() -> "SkillLookup":
    """Resolve SkillLookup: call-scoped inject → lazy SkillNormalizer singleton."""
    injected = _skill_lookup_var.get()
    if injected is not None:
        return injected
    global _default_skill_lookup
    if _default_skill_lookup is None:
        from ...skill_graph import SkillNormalizer

        _default_skill_lookup = SkillNormalizer()
    return _default_skill_lookup
