import type {
  CvAnalysisResult,
  HrBriefing,
  HrJdGap,
  HrJdWeakness,
  HrStrengthItem,
} from '@/types/cv-analysis';

/**
 * Prefer stored hr_briefing. For older analyses without it, derive a
 * minimal recruiter brief from JD/skills signals only (no coaching fields).
 */
export function resolveHrBriefing(result: CvAnalysisResult): HrBriefing {
  if (result.hr_briefing) {
    return {
      ...result.hr_briefing,
      experience_fit: result.hr_briefing.experience_fit ?? null,
      layout: result.hr_briefing.layout ?? null,
      top_strengths: result.hr_briefing.top_strengths ?? [],
      risk_flags: result.hr_briefing.risk_flags ?? [],
      interview_probes: result.hr_briefing.interview_probes ?? [],
      jd_gaps: result.hr_briefing.jd_gaps ?? [],
      jd_weaknesses: result.hr_briefing.jd_weaknesses ?? [],
    };
  }

  const top_strengths: HrStrengthItem[] = (result.skills_analysis?.well_evidenced ?? [])
    .slice(0, 5)
    .map((s) => ({
      claim: `Well-evidenced skill: ${s.skill_name}`,
      evidence: s.evidence?.[0]?.source_text ?? s.skill_name,
    }));

  const jd_gaps: HrJdGap[] = [
    ...(result.job_match_report?.missing_requirements ?? []).map((r) => ({
      requirement: r.requirement,
      importance:
        r.requirement_type === 'skill' ? 'critical' : 'recommended',
      evidence_sought: r.evidence_sought,
    })),
    ...(result.missing_skills_analysis?.missing_skills ?? []).map((s) => ({
      requirement: s.skill_name,
      importance:
        s.importance_score === 3
          ? 'critical'
          : s.importance_score === 2
            ? 'recommended'
            : 'optional',
      evidence_sought: s.source_in_jd,
    })),
  ];

  const jd_weaknesses: HrJdWeakness[] = jd_gaps.map((g) => ({
    category: 'skill_gap',
    description: g.requirement,
    severity: g.importance === 'critical' ? 'major' : 'minor',
    cv_evidence: '',
    jd_requirement: g.evidence_sought || g.requirement,
  }));

  const fit_score = result.job_match_report?.overall_job_match_score ?? null;
  const criticalGaps = jd_gaps.filter((g) => g.importance === 'critical').length;

  let hire_recommendation: HrBriefing['hire_recommendation'] = 'interview';
  let recommendation_rationale =
    'Derived from stored JD signals — re-run analysis for a full HR briefing.';

  if (fit_score != null && fit_score < 40) {
    hire_recommendation = 'reject';
    recommendation_rationale = 'Very low JD fit in legacy analysis data.';
  } else if (criticalGaps >= 3 || (fit_score != null && fit_score < 60)) {
    hire_recommendation = 'hold';
    recommendation_rationale =
      'Material JD gaps in legacy analysis — hold for a focused screen.';
  } else if (fit_score != null && fit_score >= 80 && criticalGaps === 0) {
    hire_recommendation = 'advance';
    recommendation_rationale = 'Strong JD fit in legacy analysis data.';
  }

  const primary = result.competency_profile?.primary_domain;
  const seniority_fit =
    primary && !result.competency_profile?.insufficient_evidence
      ? {
          expected: 'role_dependent',
          detected: `${primary.domain}:${primary.proficiency_level}`,
          gap: 'aligned',
          evidence: (primary.evidence ?? [])
            .slice(0, 3)
            .map((e) => e.source_text)
            .filter(Boolean),
        }
      : null;

  return {
    hire_recommendation,
    recommendation_rationale,
    fit_score,
    seniority_fit,
    experience_fit: null,
    layout: null,
    top_strengths,
    risk_flags: [],
    interview_probes: [],
    jd_gaps,
    jd_weaknesses,
  };
}
