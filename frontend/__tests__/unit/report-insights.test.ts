import { describe, expect, it } from 'vitest';
import {
  answerSegments,
  chapterSpeaker,
  filterProctoringEvents,
  markerGeometry,
  normalizeCaptureFlags,
  normalizeProctoringEvents,
  readSttConfidence,
  sessionDurationSeconds,
  signalSubScores,
  timelineEvents,
  transcriptSourceOf,
  voiceStatusKey,
} from '@/components/report/report-insights';
import { filterReportsByTag, reportIntegrityTag } from '@/features/reports/list-filter';
import type { IntegrityReport } from '@/types/report';
import type { ReportListItem } from '@/features/reports/types';

describe('normalizeProctoringEvents (P4)', () => {
  it('accepts camelCase and snake_case, sorts by start and derives duration', () => {
    const events = normalizeProctoringEvents([
      { id: 'b', type: 'tab_hidden', severity: 'warning', startedAtMs: 9000, endedAtMs: 12000 },
      { client_event_id: 'a', type: 'multiple_faces', severity: 'critical', started_at_ms: 1000, duration_ms: 2500, evidence_url: 'https://x/snap.jpg', question_index: 2 },
      { type: 'looking_away', severity: 'bogus', startedAtMs: 5000 },
      { severity: 'info' }, // no type/start: dropped
      'garbage',
    ]);
    expect(events.map((event) => event.type)).toEqual(['multiple_faces', 'looking_away', 'tab_hidden']);
    expect(events[0]).toMatchObject({ id: 'a', durationMs: 2500, evidenceUrl: 'https://x/snap.jpg', questionIndex: 2 });
    expect(events[1].severity).toBe('info');
    expect(events[2].durationMs).toBe(3000);
  });

  it('returns [] for old sessions without the field', () => {
    expect(normalizeProctoringEvents(undefined)).toEqual([]);
    expect(normalizeProctoringEvents(null)).toEqual([]);
  });

  it('merges capture flags from the session list and capture_flag events', () => {
    const events = normalizeProctoringEvents([
      { type: 'capture_flag', severity: 'info', startedAtMs: 0, meta: { flag: 'vision_unavailable' } },
    ]);
    expect(normalizeCaptureFlags(['screen_capture_unavailable'], events)).toEqual([
      'screen_capture_unavailable',
      'vision_unavailable',
    ]);
    expect(timelineEvents(events)).toEqual([]);
  });

  it('filters by type and severity', () => {
    const events = normalizeProctoringEvents([
      { type: 'tab_hidden', severity: 'warning', startedAtMs: 1 },
      { type: 'second_voice', severity: 'critical', startedAtMs: 2 },
    ]);
    expect(filterProctoringEvents(events, { type: 'all', severity: 'critical' }).map((e) => e.type)).toEqual(['second_voice']);
    expect(filterProctoringEvents(events, { type: 'tab_hidden', severity: 'all' })).toHaveLength(1);
  });

  it('places markers proportionally and clamps to the timeline', () => {
    expect(markerGeometry({ startedAtMs: 30_000, durationMs: 6_000 }, 60_000)).toEqual({ left: 50, width: 10 });
    expect(markerGeometry({ startedAtMs: 90_000, durationMs: 5_000 }, 60_000)).toEqual({ left: 100, width: 0 });
    expect(markerGeometry({ startedAtMs: 0, durationMs: null }, 0)).toBeNull();
  });
});

describe('integrity panel readers', () => {
  it('reads sub-scores from scorecard.weights_applied', () => {
    const integrity = {
      scorecard: { weights_applied: { voice_score: 0.9, cadence_score: 1, vision_score: 0 } },
    } as unknown as IntegrityReport;
    expect(signalSubScores(integrity)).toEqual({ voice: 0.9, cadence: 1, vision: 0 });
    expect(signalSubScores(null)).toEqual({ voice: null, cadence: null, vision: null });
  });

  it('maps the worker voice status COMPLETED to "check complete"', () => {
    expect(voiceStatusKey('COMPLETED')).toBe('review.voiceCheckComplete');
    expect(voiceStatusKey('SKIPPED_INSUFFICIENT_AUDIO')).toBe('review.voiceNotEnoughAudio');
    expect(voiceStatusKey('UNVERIFIED')).toBe('report.voice.unverified');
    expect(voiceStatusKey('SKIPPED_NO_VALID_BASELINE')).toBe('report.voice.noBaseline');
    expect(voiceStatusKey(undefined)).toBe('review.signalUnavailable');
  });
});

describe('STT confidence (P5)', () => {
  const qa = {
    feedback: {
      transcript_source: 'offline',
      stt: {
        avgLogprob: -0.9,
        lowConfidence: true,
        clipRatio: 0.01,
        hallucinationDropped: 1,
        segments: [
          { startMs: 0, endMs: 1500, text: 'I deploy on', avgLogprob: -0.3, lowConfidence: false },
          { start_ms: 1500, end_ms: 2600, text: 'Kubernetes', avg_logprob: -1.2, low_confidence: true },
        ],
      },
    },
  };

  it('reads camel/snake fields and tolerates missing feedback', () => {
    const stt = readSttConfidence(qa);
    expect(stt?.lowConfidence).toBe(true);
    expect(stt?.segments[1]).toMatchObject({ startMs: 1500, lowConfidence: true, text: 'Kubernetes' });
    expect(readSttConfidence({ feedback: null })).toBeNull();
  });

  it('uses segments only while they still match the answer text', () => {
    const stt = readSttConfidence(qa);
    expect(answerSegments('I deploy on  Kubernetes', stt, false)).toHaveLength(2);
    expect(answerSegments('I deploy on Kubernetes', stt, true)).toBeNull();
    expect(answerSegments('Something else', stt, false)).toBeNull();
  });

  it('reports the transcript source', () => {
    expect(transcriptSourceOf(qa, [])).toBe('offline');
    expect(transcriptSourceOf({ feedback: null }, [])).toBe('live');
    expect(
      transcriptSourceOf(qa, [
        { id: '1', question_index: 1, previous_text: 'a', corrected_text: 'b', reason: 'r', corrected_by: null, corrected_at: '2026-10-18T00:00:00Z' },
      ]),
    ).toBe('corrected');
  });
});

describe('chapterSpeaker', () => {
  it('prefers the server label', () => {
    expect(chapterSpeaker({ sentence_text: 'anything', question_index: 1, speaker: 'ai' }, 'q')).toBe('ai');
  });
  it('infers AI when the sentence reads the question', () => {
    const question = 'Tell me about a time you designed a scalable REST API';
    expect(chapterSpeaker({ sentence_text: 'Tell me about a time you designed a scalable REST API.', question_index: 1 }, question)).toBe('ai');
    expect(chapterSpeaker({ sentence_text: 'I built the payments service with Go and Postgres.', question_index: 1 }, question)).toBe('candidate');
  });
});

describe('sessionDurationSeconds', () => {
  it('falls back to timestamps when duration_seconds is 0', () => {
    expect(
      sessionDurationSeconds({ duration_seconds: 0, started_at: '2026-10-18T10:00:00Z', completed_at: '2026-10-18T10:03:30Z' }),
    ).toBe(210);
    expect(sessionDurationSeconds({ duration_seconds: 95 })).toBe(95);
    expect(sessionDurationSeconds({ duration_seconds: 0 })).toBeNull();
  });
});

describe('report list integrity filter', () => {
  const rows = [
    { session_id: '1', integrity_tag: 'green' },
    { session_id: '2', integrity_tag: 'RED' },
    { session_id: '3', integrity_tag: null },
  ] as unknown as ReportListItem[];
  it('normalises tags and filters', () => {
    expect(rows.map(reportIntegrityTag)).toEqual(['GREEN', 'RED', 'NONE']);
    expect(filterReportsByTag(rows, 'RED').map((r) => r.session_id)).toEqual(['2']);
    expect(filterReportsByTag(rows, 'NONE').map((r) => r.session_id)).toEqual(['3']);
    expect(filterReportsByTag(rows, 'all')).toHaveLength(3);
  });
});
