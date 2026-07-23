export interface EvidenceReference {
  evidence_type: string;
  source_text: string;
  conclusion_reference: string;
  evidence_status: 'sufficient' | 'insufficient_evidence';
}

export interface JobMatchWeights {
  skills: number;
  responsibility: number;
  keyword: number;
}

export interface MissingRequirement {
  requirement: string;
  requirement_type: 'skill' | 'competency' | 'responsibility';
  evidence_sought: string;
}

export interface JobMatchReport {
  keyword_match_percentage: number;
  skills_match_percentage: number;
  responsibility_match_percentage: number;
  overall_job_match_score: number;
  weights: JobMatchWeights;
  missing_requirements: MissingRequirement[];
}

export interface MissingSkillItem {
  skill_name: string;
  importance_score: 1 | 2 | 3;
  importance_confidence: number;
  source_in_jd: 'required_skills' | 'competencies' | 'contextual';
}

export interface MissingSkillsAnalysis {
  missing_skills: MissingSkillItem[];
}

export interface SkillAssessment {
  skill_name: string;
  classification: 'well-evidenced' | 'unsupported' | 'implicit';
  evidence: EvidenceReference[];
}

export interface SkillsAnalysis {
  well_evidenced: SkillAssessment[];
  unsupported: SkillAssessment[];
  implicit: SkillAssessment[];
  experience_duration: Record<string, number> | null;
}

export interface DomainProficiency {
  domain: string;
  proficiency_level: 'beginner' | 'intermediate' | 'advanced' | 'expert';
  confidence_score: number;
  evidence: EvidenceReference[];
}

export interface CompetencyProfile {
  primary_domain: DomainProficiency | null;
  secondary_domains: DomainProficiency[];
  insufficient_evidence: boolean;
}

export interface HrStrengthItem {
  claim: string;
  evidence: string;
}

export interface HrRiskFlag {
  code: string;
  severity: 'critical' | 'major' | 'minor' | string;
  description: string;
  evidence: string;
}

export interface HrInterviewProbe {
  question: string;
  target_skill: string;
  why: string;
  difficulty: 'easy' | 'medium' | 'hard' | string;
}

export interface HrJdGap {
  requirement: string;
  importance: 'critical' | 'recommended' | 'optional' | string;
  evidence_sought: string;
}

export interface HrSeniorityFit {
  expected: string;
  detected: string;
  gap: string;
  evidence: string[];
}

export interface HrExperienceFit {
  cv_years: number | null;
  jd_required_years: number | null;
  gap_years: number | null;
  assessment: 'meets' | 'below' | 'exceeds' | 'unknown' | string;
}

export interface HrLayoutAssessment {
  quality_rating: 'poor' | 'fair' | 'good' | 'excellent' | string;
  missing_sections: string[];
  commentary: string;
}

export interface HrJdWeakness {
  category:
    | 'skill_gap'
    | 'experience_years'
    | 'responsibility_gap'
    | 'seniority_gap'
    | string;
  description: string;
  severity: 'critical' | 'major' | 'minor' | string;
  cv_evidence: string;
  jd_requirement: string;
}

export type HireRecommendation = 'advance' | 'interview' | 'hold' | 'reject';

export interface HrBriefing {
  hire_recommendation: HireRecommendation | string;
  recommendation_rationale: string;
  fit_score: number | null;
  seniority_fit: HrSeniorityFit | null;
  experience_fit: HrExperienceFit | null;
  layout: HrLayoutAssessment | null;
  top_strengths: HrStrengthItem[];
  risk_flags: HrRiskFlag[];
  interview_probes: HrInterviewProbe[];
  jd_gaps: HrJdGap[];
  jd_weaknesses: HrJdWeakness[];
}

/** HR-facing analysis contract returned by GET /cv/:id/analysis */
export interface CvAnalysisResult {
  user_id: string;
  file_id: string;
  language: 'en' | 'vi';
  analysis_confidence: number;
  skills_analysis: SkillsAnalysis;
  competency_profile: CompetencyProfile;
  evidence_support: EvidenceReference[];
  job_match_report: JobMatchReport | null;
  missing_skills_analysis: MissingSkillsAnalysis | null;
  hr_briefing?: HrBriefing | null;
  analysis_duration_ms: number;
  created_at: string;
}
