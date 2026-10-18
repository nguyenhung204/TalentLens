import { describe, expect, it } from 'vitest';
import {
  buildPdfProctoringSummary,
  buildPdfTranscript,
  pdfDurationLabel,
} from '@/app/internal/pdf-template/[sessionId]/pdf-proctoring';
import type { PdfReportBundle } from '@/lib/pdf-report-data';

function bundle(overrides: Partial<PdfReportBundle> = {}): PdfReportBundle {
  return {
    session: {
      id: 's1',
      overall_score: 7,
      summary: null,
      duration_seconds: 0,
      started_at: '2026-10-18T10:00:00Z',
      completed_at: '2026-10-18T10:03:45Z',
      attempt_count: 1,
      max_attempts: 3,
      questions: [
        { question_index: 0, question_text: 'Hello', answer_text: 'Hi', score: null },
        { question_index: 1, question_text: 'Deploy?', answer_text: 'Kubernetes\n[needs_human_review]', score: 6, feedback: { stt: { lowConfidence: true, segments: [] } } },
        { question_index: 2, question_text: 'Testing?', answer_text: null, score: null },
      ],
    },
    chapters: [],
    cv: null,
    jdMatch: null,
    integrity: {
      integrity_tag: 'yellow',
      final_trust_score: 0.6,
      vision_telemetry: { face_present_ratio: 0.42, looking_away_ms: 12_400, multiple_faces_events: 1 },
      voice_biometrics: { mismatched_turns_count: 0 },
    },
    media: {
      interrupt_events: [{ id: 'i1' }, { id: 'i2' }],
      proctoringEvents: [
        { type: 'second_voice', severity: 'critical', startedAtMs: 61_000, durationMs: 2_500, questionIndex: 2, source: 'server' },
        { type: 'fullscreen_exit', severity: 'info', startedAtMs: 5_000 },
        { type: 'capture_flag', severity: 'info', startedAtMs: 0, meta: { flag: 'screen_surface_unverified' } },
      ],
    },
    transcriptReview: { corrections: [{ question_index: 1 }] },
    error: null,
    ...overrides,
  };
}

describe('PDF proctoring mapping', () => {
  it('summarises presence, gaze, faces, voices, interrupts and key events', () => {
    const summary = buildPdfProctoringSummary(bundle());
    expect(summary).toMatchObject({
      tag: 'YELLOW',
      trust: '0.60',
      facePresent: '42%',
      lookingAwaySeconds: 12,
      multipleFaces: 1,
      secondVoice: 1,
      interrupts: 2,
      attempts: '1/3',
    });
    // info events are left out of the key-event list; capture flags become notes.
    expect(summary.keyEvents).toEqual([
      { time: '1:01', label: 'Another voice', severity: 'critical', duration: '0:02', question: 'Q2' },
    ]);
    expect(summary.captureFlags[0]).toContain('did not confirm');
  });

  it('tolerates old sessions without integrity or media', () => {
    const summary = buildPdfProctoringSummary(bundle({ integrity: null, media: null }));
    expect(summary).toMatchObject({ tag: null, facePresent: null, interrupts: 0, keyEvents: [] });
  });

  it('builds the per-question transcript with edited / low-confidence marks', () => {
    const entries = buildPdfTranscript(bundle());
    expect(entries.map((entry) => entry.label)).toEqual(['Greeting', 'Q1', 'Q2']);
    expect(entries[1]).toMatchObject({ answer: 'Kubernetes', edited: true, lowConfidence: true });
    expect(entries[2].answer).toBeNull();
  });

  it('derives the duration when duration_seconds is 0', () => {
    expect(pdfDurationLabel(bundle())).toBe('3:45');
  });
});
