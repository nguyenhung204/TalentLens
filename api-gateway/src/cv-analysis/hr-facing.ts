import type {
  CvAnalysisResult,
  HrBriefing,
  HrJdGap,
  HrJdWeakness,
  HrStrengthItem,
} from './interfaces';

/** Ensure hr_briefing exists, then return the HR-facing client payload. */
export function toHrFacingAnalysis(data: CvAnalysisResult): CvAnalysisResult {
  const hr_briefing = normalizeBriefing(
    data.hr_briefing ?? deriveHrBriefing(data),
  );
  return {
    user_id: data.user_id,
    file_id: data.file_id,
    language: data.language,
    analysis_confidence: data.analysis_confidence,
    skills_analysis: data.skills_analysis,
    competency_profile: data.competency_profile,
    evidence_support: data.evidence_support ?? [],
    job_match_report: data.job_match_report ?? null,
    missing_skills_analysis: data.missing_skills_analysis ?? null,
    hr_briefing,
    analysis_duration_ms: data.analysis_duration_ms,
    created_at: data.created_at,
  };
}

function normalizeBriefing(briefing: HrBriefing): HrBriefing {
  return {
    ...briefing,
    experience_fit: briefing.experience_fit ?? null,
    layout: briefing.layout ?? null,
    top_strengths: briefing.top_strengths ?? [],
    risk_flags: briefing.risk_flags ?? [],
    interview_probes: briefing.interview_probes ?? [],
    jd_gaps: briefing.jd_gaps ?? [],
    jd_weaknesses: briefing.jd_weaknesses ?? [],
  };
}

function deriveHrBriefing(data: CvAnalysisResult): HrBriefing {
  const top_strengths: HrStrengthItem[] = (
    data.skills_analysis?.well_evidenced ?? []
  )
    .slice(0, 5)
    .map((s) => ({
      claim: `Well-evidenced skill: ${s.skill_name}`,
      evidence: s.evidence?.[0]?.source_text ?? s.skill_name,
    }));

  const jd_gaps: HrJdGap[] = [
    ...(data.job_match_report?.missing_requirements ?? []).map((r) => ({
      requirement: r.requirement,
      importance: r.requirement_type === 'skill' ? 'critical' : 'recommended',
      evidence_sought: r.evidence_sought,
    })),
    ...(data.missing_skills_analysis?.missing_skills ?? []).map((s) => ({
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

  const fit_score = data.job_match_report?.overall_job_match_score ?? null;
  const criticalGaps = jd_gaps.filter(
    (g) => g.importance === 'critical',
  ).length;

  let hire_recommendation = 'interview';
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

  const primary = data.competency_profile?.primary_domain;
  const seniority_fit =
    primary && !data.competency_profile?.insufficient_evidence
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
