import { describe, it, expect } from 'vitest';
import {
  buildDetailedSummary,
  hasHighlightableCvEvidence,
} from '@/components/jd-briefing-panel';
import type { JdMatchResult, SkillEvidence } from '@/types/jd-match';
import { translate } from '@/lib/i18n';

function skill(over: Partial<SkillEvidence>): SkillEvidence {
  return {
    skill_name: 'Kafka',
    status: 'missing_critical',
    evidence: '',
    source_section: '',
    reasoning: '',
    suggestion: '',
    ...over,
  };
}

function minimalResult(over: Partial<JdMatchResult>): JdMatchResult {
  return {
    summary_verdict: '',
    skill_details: [],
    top_strengths: [],
    critical_gaps: [],
    improvements: [],
    level_match: {
      expected_level: 'Senior',
      detected_level: 'Mid-level',
      is_match: false,
      level_gap: 'underqualified',
      explanation: '',
      evidence_points: [],
      years_detected: 2,
    },
    overall_score: { score: 0, reasoning: '', factors: [], deductions: [] },
    skills_score: { score: 0, reasoning: '', factors: [], deductions: [] },
    experience_score: { score: 0, reasoning: '', factors: [], deductions: [] },
    keyword_score: { score: 0, reasoning: '', factors: [], deductions: [] },
    scoring_weights: {},
    scoring_methodology: '',
    ats_keywords_to_add: [],
    skill_frequencies: [],
    format_check: null,
    section_presence: null,
    tone_analysis: null,
    content_issues: [],
    radar_scores: null,
    ...over,
  };
}

describe('buildDetailedSummary', () => {
  it('preserves the full opening of summary_verdict without sentence chopping', () => {
    const opening =
      'Ứng viên phù hợp khá tốt với JD (khoảng 1.5 năm KN). Có NestJS trên dự án Zolo.';
    const paras = buildDetailedSummary(
      minimalResult({ summary_verdict: opening }),
      (key) => translate('vi', key),
    );
    expect(paras[0]).toBe(opening);
    expect(paras[0]).toContain('Ứng viên phù hợp khá tốt');
  });

  it('splits only on newlines and keeps every block', () => {
    const verdict = 'Câu mở đầu tổng quan.\n\nĐiểm mạnh chi tiết. Gap cần hỏi.';
    const paras = buildDetailedSummary(
      minimalResult({ summary_verdict: verdict }),
      (key) => translate('en', key),
    );
    expect(paras[0]).toBe('Câu mở đầu tổng quan.');
    expect(paras[1]).toBe('Điểm mạnh chi tiết. Gap cần hỏi.');
  });

  it('uses Vietnamese template labels when locale is vi', () => {
    const paras = buildDetailedSummary(
      minimalResult({
        summary_verdict: 'Tổng quan khớp JD.',
        skill_details: [
          {
            skill_name: 'NestJS',
            status: 'matched',
            evidence: 'Built APIs',
            source_section: 'experience',
            reasoning: '',
            suggestion: '',
          },
          {
            skill_name: 'Kafka',
            status: 'missing_critical',
            evidence: '',
            source_section: '',
            reasoning: '',
            suggestion: '',
          },
        ],
        level_match: {
          expected_level: 'Senior',
          detected_level: 'Mid-level',
          is_match: false,
          level_gap: 'underqualified',
          explanation: 'Thiếu ownership rõ.',
          evidence_points: [],
          years_detected: 2,
        },
      }),
      (key) => translate('vi', key),
    );
    expect(paras.some((p) => p.startsWith('Cấp bậc so với JD:'))).toBe(true);
    expect(paras.some((p) => p.includes('Skill có dẫn chứng trên CV so với JD'))).toBe(
      true,
    );
    expect(
      paras.some((p) => p.includes('Yêu cầu bắt buộc của JD thiếu hoàn toàn trên CV')),
    ).toBe(true);
    expect(paras.every((p) => !p.includes('Skills with CV evidence'))).toBe(true);
  });
});

describe('hasHighlightableCvEvidence', () => {
  it('is false when evidence is missing or blank (no Show on CV)', () => {
    expect(hasHighlightableCvEvidence(skill({ evidence: '' }))).toBe(false);
    expect(hasHighlightableCvEvidence(skill({ evidence: '   ' }))).toBe(false);
  });

  it('is false for LLM absence phrases that are not CV quotes', () => {
    expect(
      hasHighlightableCvEvidence(
        skill({ evidence: 'No matching evidence found on the CV.' }),
      ),
    ).toBe(false);
    expect(
      hasHighlightableCvEvidence(skill({ evidence: 'Not found on the CV' })),
    ).toBe(false);
    expect(
      hasHighlightableCvEvidence(
        skill({ evidence: 'Không tìm thấy dẫn chứng khớp trên CV.' }),
      ),
    ).toBe(false);
  });

  it('is true for matched or thin-gap quotes worth jumping to', () => {
    expect(
      hasHighlightableCvEvidence(
        skill({
          skill_name: 'NestJS',
          status: 'matched',
          evidence: 'Built NestJS APIs at Zolo',
          source_section: 'experience',
        }),
      ),
    ).toBe(true);
    expect(
      hasHighlightableCvEvidence(
        skill({
          evidence: 'Skills: Kafka, Redis',
          status: 'thin',
        }),
      ),
    ).toBe(true);
  });
});

describe('missing vs thin framing', () => {
  it('summary lists missing_* skills with missing copy (not thin-only)', () => {
    const paras = buildDetailedSummary(
      minimalResult({
        summary_verdict: 'Overview.',
        skill_details: [
          skill({ skill_name: 'Express', status: 'missing_critical' }),
          skill({ skill_name: 'MySQL', status: 'missing_critical' }),
          skill({
            skill_name: 'Redis',
            status: 'thin',
            evidence: 'Skills: Redis',
            source_section: 'skills',
          }),
        ],
      }),
      (key) => translate('en', key),
    );
    const missingPara = paras.find((p) => p.includes('missing entirely'));
    expect(missingPara).toBeTruthy();
    expect(missingPara).toContain('Express');
    expect(missingPara).toContain('MySQL');
    const thinPara = paras.find((p) => p.includes('thin CV evidence'));
    expect(thinPara).toBeTruthy();
    expect(thinPara).toContain('Redis');
  });
});
