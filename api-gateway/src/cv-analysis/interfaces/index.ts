export interface CvAnalysisResult {
  user_id: string;
  file_id: string;
  language: string;
  analysis_confidence: number;
  skills_analysis: SkillsAnalysisResult;
  competency_profile: CompetencyProfile;
  evidence_support: EvidenceReference[];
  job_match_report: JobMatchReport | null;
  missing_skills_analysis: MissingSkillsAnalysis | null;
  hr_briefing?: HrBriefing | null;
  analysis_duration_ms: number;
  created_at: string;
}

export interface HrStrengthItem {
  claim: string;
  evidence: string;
}

export interface HrRiskFlag {
  code: string;
  severity: string;
  description: string;
  evidence: string;
}

export interface HrInterviewProbe {
  question: string;
  target_skill: string;
  why: string;
  difficulty: string;
}

export interface HrJdGap {
  requirement: string;
  importance: string;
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
  assessment: string;
}

export interface HrLayoutAssessment {
  quality_rating: string;
  missing_sections: string[];
  commentary: string;
}

export interface HrJdWeakness {
  category: string;
  description: string;
  severity: string;
  cv_evidence: string;
  jd_requirement: string;
}

export interface HrBriefing {
  hire_recommendation: string;
  recommendation_rationale: string;
  fit_score: number | null;
  seniority_fit: HrSeniorityFit | null;
  experience_fit?: HrExperienceFit | null;
  layout?: HrLayoutAssessment | null;
  top_strengths: HrStrengthItem[];
  risk_flags: HrRiskFlag[];
  interview_probes: HrInterviewProbe[];
  jd_gaps: HrJdGap[];
  jd_weaknesses?: HrJdWeakness[];
}

export interface JobMatchReport {
  keyword_match_percentage: number;
  skills_match_percentage: number;
  responsibility_match_percentage: number;
  overall_job_match_score: number;
  weights: JobMatchWeights;
  missing_requirements: MissingRequirement[];
}

export interface JobMatchWeights {
  skills: number;
  responsibility: number;
  keyword: number;
}

export interface MissingRequirement {
  requirement: string;
  requirement_type: string;
  evidence_sought: string;
}

export interface MissingSkillsAnalysis {
  missing_skills: MissingSkillItem[];
}

export interface MissingSkillItem {
  skill_name: string;
  importance_score: number;
  importance_confidence: number;
  source_in_jd: string;
}

export interface SkillsAnalysisResult {
  well_evidenced: SkillAssessment[];
  unsupported: SkillAssessment[];
  implicit: SkillAssessment[];
  experience_duration: Record<string, number> | null;
}

export interface SkillAssessment {
  skill_name: string;
  classification: string;
  evidence: EvidenceReference[];
}

export interface CompetencyProfile {
  primary_domain: DomainProficiency | null;
  secondary_domains: DomainProficiency[];
  insufficient_evidence: boolean;
}

export interface DomainProficiency {
  domain: string;
  proficiency_level: string;
  confidence_score: number;
  evidence: EvidenceReference[];
}

export interface EvidenceReference {
  evidence_type: string;
  source_text: string;
  conclusion_reference: string;
  evidence_status: string;
}
