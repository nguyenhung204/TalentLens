export interface ATSWeights {
  structure: number;
  readability: number;
  completeness: number;
  keyword_coverage: number;
}

export interface ScoringComponent {
  factor: string;
  score: number;
  weight: number;
  weighted_contribution: number;
}

export interface ATSCompatibility {
  overall_score: number;
  structure_score: number;
  readability_score: number;
  completeness_score: number;
  keyword_coverage_score: number;
  weights: ATSWeights;
  scoring_breakdown: ScoringComponent[];
}

export interface LayoutEvaluation {
  quality_rating: 'poor' | 'fair' | 'good' | 'excellent';
  section_ordering_assessment: string;
  content_density_assessment: string;
  whitespace_balance_assessment: string;
  information_hierarchy_assessment: string;
  missing_sections: string[];
  commentary: string;
}

export interface EvidenceReference {
  evidence_type: string;
  source_text: string;
  conclusion_reference: string;
  evidence_status: 'sufficient' | 'insufficient_evidence';
}

export interface WeaknessItem {
  weakness_type: string;
  severity: 'critical' | 'major' | 'minor';
  description: string;
  affected_section: string;
  evidence: EvidenceReference;
}

export interface ImprovementSuggestion {
  section_reference: string;
  issue: string;
  recommendation: string;
  priority: number;
  related_weakness_type: string | null;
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

export interface FlaggedEntry {
  entry_text: string;
  before_example: string;
  after_example: string;
}

export interface QuantifiableAchievementResult {
  quantifiable_coverage_ratio: number;
  total_entries: number;
  entries_with_quantifiable: number;
  flagged_entries: FlaggedEntry[];
}

export interface CvCompletenessReport {
  contact_info: boolean;
  summary: boolean;
  skills: boolean;
  experience: boolean;
  education: boolean;
  projects: boolean;
  completeness_status: 'complete' | 'incomplete';
  missing_sections: string[];
}

export interface CvAnalysisResult {
  user_id: string;
  file_id: string;
  language: 'en' | 'vi';
  analysis_confidence: number;
  ats_compatibility: ATSCompatibility;
  layout_evaluation: LayoutEvaluation;
  weakness_report: WeaknessItem[];
  improvement_suggestions: ImprovementSuggestion[];
  cv_completeness: CvCompletenessReport;
  quantifiable_achievement: QuantifiableAchievementResult;
  skills_analysis: SkillsAnalysis;
  competency_profile: CompetencyProfile;
  evidence_support: EvidenceReference[];
  job_match_report: JobMatchReport | null;
  missing_skills_analysis: MissingSkillsAnalysis | null;
  analysis_duration_ms: number;
  created_at: string;
}
