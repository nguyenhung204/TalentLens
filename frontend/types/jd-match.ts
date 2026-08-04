/**
 * Enriched JD Match analysis types.
 * Inspired by industry-leading CV checkers + our evidence-based approach.
 */

export interface ScoreExplanation {
  score: number;
  reasoning: string;
  factors: string[];
  deductions: string[];
}

export interface SkillEvidence {
  skill_name: string;
  status: 'matched' | 'thin' | 'missing_critical' | 'missing_nice_to_have';
  evidence: string;
  source_section: string;
  reasoning: string;
  suggestion: string;
}

export interface LevelMatchResult {
  expected_level: string;
  detected_level: string;
  is_match: boolean;
  level_gap: 'none' | 'underqualified' | 'overqualified';
  explanation: string;
  evidence_points: string[];
  years_detected: number;
}

export interface ImprovementAction {
  priority: number;
  category: 'skills_gap' | 'experience' | 'keywords' | 'formatting' | 'level';
  title: string;
  description: string;
  current_state: string;
  suggested_change: string;
  impact: 'high' | 'medium' | 'low';
}

export interface SkillFrequency {
  skill_name: string;
  jd_count: number;
  cv_count: number;
  is_required: boolean;
  status: 'matched' | 'missing';
}

export interface FormatCheck {
  date_format_consistent: boolean;
  cv_length_appropriate: boolean;
  bullet_points_quality: 'good' | 'fair' | 'poor';
  cv_pages: number;
  date_format_note: string;
  length_note: string;
  bullets_note: string;
}

export interface SectionPresence {
  contact_info: boolean;
  job_title: boolean;
  summary: boolean;
  experience: boolean;
  education: boolean;
  skills: boolean;
  projects: boolean;
  certifications: boolean;
  missing_sections: string[];
  note: string;
}

export interface ToneAnalysis {
  tone_match: boolean;
  detected_tones: string[];
  buzzwords_found: string[];
  tone_note: string;
}

export interface ContentIssue {
  issue_type: 'quantifiable' | 'grammar' | 'vague' | 'spelling';
  original_text: string;
  explanation: string;
  suggested_fix: string;
}

export interface RadarScores {
  content: number;
  skills: number;
  format: number;
  sections: number;
  style: number;
}

export interface JdMatchResult {
  overall_score: ScoreExplanation;
  skills_score: ScoreExplanation;
  experience_score: ScoreExplanation;
  keyword_score: ScoreExplanation;
  scoring_weights: Record<string, number>;
  scoring_methodology: string;
  level_match: LevelMatchResult;
  skill_details: SkillEvidence[];
  improvements: ImprovementAction[];
  summary_verdict: string;
  top_strengths: string[];
  critical_gaps: string[];
  ats_keywords_to_add: string[];
  /** Locale the LLM wrote this result in (`cv_jd_match_results.language`). */
  language?: string;
  // New enriched fields
  skill_frequencies: SkillFrequency[];
  format_check: FormatCheck | null;
  section_presence: SectionPresence | null;
  tone_analysis: ToneAnalysis | null;
  content_issues: ContentIssue[];
  radar_scores: RadarScores | null;
}

export type JdMatchMode = 'by_jd_text';
