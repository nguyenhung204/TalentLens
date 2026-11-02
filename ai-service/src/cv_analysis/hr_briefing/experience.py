"""HR briefing: CV vs JD years-of-experience comparison."""

from __future__ import annotations

from ..models import (
    HrExperienceFit,
    HrJdWeakness,
)


def _as_float(value: object) -> float | None:
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _build_experience_fit(
    *, cv_years: float | None, jd_required_years: float | None
) -> HrExperienceFit | None:
    """Compare CV years vs JD-required years. Returns None when both unknown."""
    if cv_years is None and jd_required_years is None:
        return None

    gap_years: float | None = None
    assessment = "unknown"
    if cv_years is not None and jd_required_years is not None:
        gap_years = round(jd_required_years - cv_years, 1)
        if gap_years > 1:
            assessment = "below"
        elif gap_years < -1:
            assessment = "exceeds"
        else:
            assessment = "meets"

    return HrExperienceFit(
        cv_years=cv_years,
        jd_required_years=jd_required_years,
        gap_years=gap_years,
        assessment=assessment,
    )


def _experience_jd_weakness(fit: HrExperienceFit | None) -> HrJdWeakness | None:
    """Surface a below-requirement experience gap as a JD-relative weakness."""
    if fit is None or fit.assessment != "below" or fit.gap_years is None:
        return None
    return HrJdWeakness(
        category="experience_years",
        description=(
            f"CV shows ~{fit.cv_years} years of relevant experience vs "
            f"~{fit.jd_required_years} years required by the JD."
        ),
        severity="major" if fit.gap_years >= 2 else "minor",
        cv_evidence=f"~{fit.cv_years} years estimated from experience date ranges",
        jd_requirement=f"~{fit.jd_required_years}+ years required",
    )
