import { describe, expect, it } from 'vitest';
import * as model from '@/lib/report-model';

// Characterization of the public surface of lib/report-model, recorded from the
// pre-split single-file implementation. No timezone-dependent output is
// snapshotted (formatDateTime / local-year helpers use fixed mid-year instants).

const t = ((key: string) => `[${key}]`) as never;

const session = {
  id: 's1',
  status: 'paused',
  overall_score: 6.4,
  created_at: '2025-06-15T10:00:00Z',
  started_at: '2025-06-15T10:05:00Z',
  paused_at: '2025-06-15T10:20:00Z',
  completed_at: '2025-06-15T10:40:00Z',
  last_interrupt_reason: 'tab_switch',
  summary: {
    summary_text: 'Solid.\n[needs_human_review]',
    performance_rating: 'Good',
    strengths: ['a', ' ', 'b[needs_human_review]'],
    areas_for_improvement: ['c'],
    recommendations: null,
    coverage: [
      { concept: 'x', status: 'mentioned', startMs: 5, end_ms: 9, assignedQuestionIndex: 2 },
      { concept: '  ', status: 'covered' },
      'junk',
    ],
  },
  coverage_json: null,
  questions: [
    { id: 'q0', question_index: 0, score: 9 },
    { id: 'q1', question_index: 1, score: '8.5', answer_summary: 'ok [needs_human_review]' },
    { id: 'q2', question_index: 2, score: null },
    {
      id: 'q3',
      question_index: 3,
      score: 3,
      feedback: {
        strengths: ['s1'],
        weaknesses: ['w1'],
        improvement_suggestions: ['i1'],
        critic_notes: 'crit\n[needs_human_review]',
        needs_human_review: true,
      },
      semantic_match: { matched_concepts: ['m'], missing_concepts: ['n'], hr_notes: 'hr' },
    },
  ],
} as never;

describe('report-model public surface', () => {
  it('formatting helpers', () => {
    expect(model.formatMs(61999)).toBe('1:01');
    expect(model.formatMs(-5)).toBe('0:00');
    expect(model.formatDuration(125)).toBe('2:05');
    expect(model.formatDuration(null)).toBe('-');
    expect(model.formatDateTime('nope', 'vi')).toBe('-');
    expect(model.formatDateTime(null, 'en')).toBe('-');
    expect(model.formatDateTime('2025-06-15T10:00:00Z', 'en')).toMatch(/2025/);
    expect(model.formatPercent(0.456)).toBe('46%');
    expect(model.formatPercent('72')).toBe('72%');
    expect(model.formatPercent(undefined)).toBe('-');
    expect(model.toNumber('')).toBeNull();
    expect(model.toNumber('3.5')).toBe(3.5);
    expect(model.toNumber('x')).toBeNull();
    expect(model.questionLabel(0)).toBe('Greeting');
    expect(model.questionLabel(0, t)).toBe('[review.questionGreeting]');
    expect(model.questionLabel(4)).toBe('Q4');
    expect(model.reportReference(null, null)).toBe('RPT-PENDING');
    expect(model.reportReference('ab-cd-ef-12-34', '2025-06-15T12:00:00Z')).toBe('RPT-2025-ABCDEF');
  });

  it('review flags', () => {
    expect(model.REVIEW_FLAG).toBe('[needs_human_review]');
    expect(model.hasReviewFlag(true)).toBe(true);
    expect(model.hasReviewFlag('x [needs_human_review]')).toBe(true);
    expect(model.hasReviewFlag(1)).toBe(false);
    expect(model.stripReviewFlag('a\n[needs_human_review]')).toBe('a');
    expect(model.summaryNeedsReview(null)).toBe(false);
    expect(model.summaryNeedsReview({ summary: '[needs_human_review]' })).toBe(true);
    expect(model.qaNeedsReview({ answer_summary: 'x' } as never)).toBe(false);
    expect(model.qaNeedsReview({ semantic_match: { needs_human_review: true } } as never)).toBe(true);
  });

  it('tones and fit band', () => {
    expect([null, 4.9, 5, 7].map((s) => model.scoreTone(s))).toEqual(['neutral', 'poor', 'fair', 'good']);
    expect(model.FIT_LEVELS).toEqual(['low', 'partial', 'good', 'strong']);
    expect([null, 'x', 4, 5, 7, 8].map((s) => model.fitLevel(s))).toEqual([
      null, null, 'low', 'partial', 'good', 'strong',
    ]);
    expect(['low', 'partial', 'good', 'strong', null].map((l) => model.fitBandTone(l as never))).toEqual([
      'poor', 'fair', 'good', 'good', 'neutral',
    ]);
    expect(['Poor', 'needs improvement', 'Excellent', '?'].map((r) => model.ratingTone(r))).toEqual([
      'poor', 'fair', 'good', 'neutral',
    ]);
    expect(['green', 'YELLOW', 'red', null].map((r) => model.trustTone(r))).toEqual([
      'good', 'fair', 'poor', 'neutral',
    ]);
    expect(model.FIT_TONE).toEqual({
      strong_match: 'good', partial_match: 'fair', weak_match: 'fair', no_match: 'poor',
    });
    expect(['STRONG_MATCH', 'no_match', 'zz', null].map((r) => model.fitTone(r))).toEqual([
      'good', 'poor', 'neutral', 'neutral',
    ]);
  });

  it('summary, coverage, answer detail, series', () => {
    expect(model.readExecutiveSummary(session)).toMatchSnapshot('executive-summary');
    expect(model.readExecutiveSummary(null)).toMatchSnapshot('executive-summary-null');
    const items = model.readCoverageItems(session);
    expect(items).toMatchSnapshot('coverage-items');
    expect(
      model.readCoverageItems({ coverage_json: { items: [{ concept: 'k', status: 'weak' }] } } as never),
    ).toMatchSnapshot('coverage-json');
    expect(model.readCoverageItems(null)).toEqual([]);
    expect(['covered', 'Partial', 'x'].map((s) => model.coverageTone(s))).toEqual(['good', 'fair', 'poor']);
    expect(model.coverageForQuestion(items, 2)).toHaveLength(1);
    const qs = (session as unknown as { questions: never[] }).questions;
    expect(model.readAnswerDetail(qs[3])).toMatchSnapshot('answer-detail');
    expect(model.readAnswerDetail(qs[0])).toMatchSnapshot('answer-detail-empty');
    expect(model.questionScoreSeries(session)).toMatchSnapshot('score-series');
    expect(model.questionScoreSeries(null)).toEqual([]);
    expect(model.competencySeries(null)).toEqual([]);
    expect(
      model.competencySeries({
        competency_profile: {
          primary_domain: { domain: 'backend', confidence_score: 0.82 },
          secondary_domains: [{ domain: 'ops', confidence_score: 5 }, null],
        },
      } as never),
    ).toMatchSnapshot('competency-series');
  });

  it('chapters, timeline, audit', () => {
    const chapters = [
      { question_index: 1, sentence_index: 0, start_ms: 42000, end_ms: 50000, sentence_text: 'a' },
      { question_index: 2, sentence_index: 0, start_ms: 60000, end_ms: 98000, sentence_text: 'b' },
      { question_index: 1, sentence_index: 1, start_ms: 51000, end_ms: 70000, sentence_text: 'c' },
    ];
    const grouped = model.chaptersByQuestion(chapters);
    expect([...grouped.entries()].map(([k, v]) => [k, v.map((e) => e.globalIdx)])).toEqual([
      [1, [0, 2]],
      [2, [1]],
    ]);
    expect(model.clipRange(chapters)).toBe('0:42 – 1:38');
    expect(model.clipRange([])).toBeNull();
    const interrupts = [
      { id: 'i', attempt_number: 1, question_index: 1, reasons: ['a', 'b'], created_at: '2025-06-15T10:10:00Z' },
    ];
    expect(model.buildTimeline(session, interrupts)).toMatchSnapshot('timeline');
    expect(model.buildTimeline(null, [])).toEqual([]);
    expect(
      model
        .sortAuditEntries([
          { actor: 'a', action: 'x', entity_type: 'e', created_at: '2025-01-01T00:00:00Z' },
          { actor: 'b', action: 'y', entity_type: 'e', created_at: '2025-02-01T00:00:00Z' },
        ])
        .map((e) => e.actor),
    ).toEqual(['b', 'a']);
  });

  it('telemetry, alerts, system status', () => {
    expect(
      model.telemetryRows({
        face_present_ratio: 0.5,
        looking_away_ms: 65000,
        voice_score: 7,
        some_new_key: true,
        total_turns: 4,
        nested: { a: 1 },
        nothing: null,
        status: 'ok',
      }),
    ).toMatchSnapshot('telemetry');
    expect(model.telemetryRows(null)).toEqual([]);
    const integrity = {
      integrity_tag: 'yellow',
      scorecard: { security_alerts: ['x'], weights_applied: { a: 1 } },
    } as never;
    expect(model.securityAlerts(integrity)).toEqual(['x']);
    expect(model.securityAlerts({ security_alerts: ['y'] } as never)).toEqual(['y']);
    expect(model.securityAlerts(null)).toEqual([]);
    expect(model.trustWeights(integrity)).toEqual({ a: 1 });
    expect(model.trustWeights(null)).toBeNull();
    const technical = { tab_switch_count: 1, fullscreen_exit_count: 2, screen_share_stop_count: 0 } as never;
    expect(model.deriveSystemStatus(integrity, technical, [{} as never], 'system_failed')).toEqual({
      kind: 'attention',
      reasons: ['interrupts:1', 'integrity:YELLOW', 'alerts:1', 'technical:3', 'system:failed'],
    });
    expect(model.deriveSystemStatus(null, null, [], 'completed')).toEqual({ kind: 'clear', reasons: [] });
    expect(model.deriveSystemStatus(null, null, [], undefined)).toEqual({ kind: 'processing', reasons: [] });
  });

  it('exports exactly the same names', () => {
    expect(Object.keys(model).sort()).toMatchSnapshot('export-names');
  });
});
