/**
 * Pure readers for the round-4 report payloads (P4 proctoring events, P5 STT
 * confidence, P6 corrections). Producers may send camelCase or snake_case and
 * old sessions send nothing, so every reader normalises defensively.
 */
import type { Chapter, IntegrityReport, QAEntry } from '@/types/report';
import type {
  ChapterSpeaker,
  ProctoringEvent,
  ProctoringSeverity,
  SttConfidence,
  SttSegment,
  TranscriptCorrection,
  TranscriptSource,
} from '@/types/report-proctoring';

type Raw = Record<string, unknown>;

function asRecord(value: unknown): Raw | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null;
}

function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function pick(raw: Raw, ...keys: string[]): unknown {
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null) return raw[key];
  }
  return undefined;
}

const SEVERITIES: ProctoringSeverity[] = ['info', 'warning', 'critical'];

/* ───────────────────────── P4 proctoring events ───────────────────────── */

export function normalizeProctoringEvents(raw: unknown): ProctoringEvent[] {
  if (!Array.isArray(raw)) return [];
  const events: ProctoringEvent[] = [];
  raw.forEach((entry, index) => {
    const row = asRecord(entry);
    if (!row) return;
    const type = str(pick(row, 'type', 'event_type'));
    const startedAtMs = num(pick(row, 'startedAtMs', 'started_at_ms'));
    if (!type || startedAtMs == null) return;
    const endedAtMs = num(pick(row, 'endedAtMs', 'ended_at_ms'));
    const severityRaw = String(pick(row, 'severity') ?? 'info').toLowerCase();
    const severity = (SEVERITIES as string[]).includes(severityRaw)
      ? (severityRaw as ProctoringSeverity)
      : 'info';
    const durationMs =
      num(pick(row, 'durationMs', 'duration_ms')) ??
      (endedAtMs != null ? Math.max(0, endedAtMs - startedAtMs) : null);
    events.push({
      id: String(pick(row, 'id', 'clientEventId', 'client_event_id') ?? `${type}-${startedAtMs}-${index}`),
      source: pick(row, 'source') === 'server' ? 'server' : 'client',
      type,
      severity,
      startedAtMs: Math.max(0, startedAtMs),
      endedAtMs,
      durationMs,
      occurredAt: str(pick(row, 'occurredAt', 'occurred_at')),
      questionIndex: num(pick(row, 'questionIndex', 'question_index')),
      evidenceUrl: str(
        pick(row, 'evidenceUrl', 'evidence_url', 'evidencePresignedUrl', 'evidence_presigned_url'),
      ),
      meta: asRecord(pick(row, 'meta')) ?? {},
    });
  });
  return events.sort((a, b) => a.startedAtMs - b.startedAtMs);
}

/** Session capture flags, plus any flag reported as a `capture_flag` event. */
export function normalizeCaptureFlags(raw: unknown, events: ProctoringEvent[] = []): string[] {
  const flags = new Set<string>();
  if (Array.isArray(raw)) raw.forEach((flag) => typeof flag === 'string' && flag && flags.add(flag));
  events
    .filter((event) => event.type === 'capture_flag')
    .forEach((event) => {
      const flag = str(event.meta.flag);
      if (flag) flags.add(flag);
    });
  return [...flags];
}

export const SEVERITY_ORDER: Record<ProctoringSeverity, number> = { info: 0, warning: 1, critical: 2 };

/** Marker colour per severity (Tailwind tokens used across the report). */
export const SEVERITY_MARKER_CLASS: Record<ProctoringSeverity, string> = {
  info: 'bg-accent',
  warning: 'bg-warning',
  critical: 'bg-destructive',
};

export interface ProctoringFilter {
  type: string | 'all';
  severity: ProctoringSeverity | 'all';
}

export function filterProctoringEvents(
  events: ProctoringEvent[],
  filter: ProctoringFilter,
): ProctoringEvent[] {
  return events.filter(
    (event) =>
      (filter.type === 'all' || event.type === filter.type) &&
      (filter.severity === 'all' || event.severity === filter.severity),
  );
}

/** Timeline markers: capture flags are session-level, not moments in time. */
export function timelineEvents(events: ProctoringEvent[]): ProctoringEvent[] {
  return events.filter((event) => event.type !== 'capture_flag');
}

/** Left offset and width (percent) of an episode on a timeline of `durationMs`. */
export function markerGeometry(
  event: Pick<ProctoringEvent, 'startedAtMs' | 'durationMs'>,
  durationMs: number,
): { left: number; width: number } | null {
  if (!(durationMs > 0)) return null;
  const left = Math.min(100, Math.max(0, (event.startedAtMs / durationMs) * 100));
  const width = Math.min(100 - left, Math.max(0, ((event.durationMs ?? 0) / durationMs) * 100));
  return { left, width };
}

export function countEventsByType(events: ProctoringEvent[]): Map<string, number> {
  const counts = new Map<string, number>();
  events.forEach((event) => counts.set(event.type, (counts.get(event.type) ?? 0) + 1));
  return counts;
}

/* ───────────────────────── integrity panels ───────────────────────── */

/** Per-signal sub-scores live under scorecard.weights_applied (scoring.py). */
export function signalSubScores(integrity: IntegrityReport | null): {
  voice: number | null;
  cadence: number | null;
  vision: number | null;
} {
  const scorecard = asRecord(integrity?.scorecard) ?? {};
  const weights = asRecord(scorecard.weights_applied) ?? {};
  return {
    voice: num(weights.voice_score ?? scorecard.voice_score),
    cadence: num(weights.cadence_score ?? scorecard.cadence_score),
    vision: num(weights.vision_score ?? scorecard.vision_score),
  };
}

/** i18n key for the voice-check status written by the integrity worker. */
export function voiceStatusKey(status: unknown): string {
  const value = String(status ?? '').toUpperCase();
  if (value.includes('INSUFFICIENT_AUDIO')) return 'review.voiceNotEnoughAudio';
  if (value === 'COMPLETED' || value === 'READY' || value === 'OK') return 'review.voiceCheckComplete';
  if (value.includes('NO_VALID_BASELINE')) return 'report.voice.noBaseline';
  if (value.includes('UNVERIFIED')) return 'report.voice.unverified';
  return 'review.signalUnavailable';
}

/* ───────────────────────── P5 STT confidence ───────────────────────── */

export function readSttConfidence(qa: Pick<QAEntry, 'feedback'>): SttConfidence | null {
  const stt = asRecord(asRecord(qa.feedback)?.stt);
  if (!stt) return null;
  const segments: SttSegment[] = Array.isArray(stt.segments)
    ? stt.segments.flatMap((entry) => {
        const seg = asRecord(entry);
        const text = seg ? str(seg.text) : null;
        if (!seg || !text) return [];
        return [
          {
            startMs: num(pick(seg, 'startMs', 'start_ms')) ?? 0,
            endMs: num(pick(seg, 'endMs', 'end_ms')) ?? 0,
            text: text.trim(),
            avgLogprob: num(pick(seg, 'avgLogprob', 'avg_logprob')),
            lowConfidence: pick(seg, 'lowConfidence', 'low_confidence') === true,
          },
        ];
      })
    : [];
  return {
    avgLogprob: num(pick(stt, 'avgLogprob', 'avg_logprob')),
    lowConfidence: pick(stt, 'lowConfidence', 'low_confidence') === true,
    clipRatio: num(pick(stt, 'clipRatio', 'clip_ratio')),
    hallucinationDropped: num(pick(stt, 'hallucinationDropped', 'hallucination_dropped')) ?? 0,
    segments,
  };
}

/**
 * Segments only describe the answer text when they still match it; after an
 * HR correction the stored segments refer to the old text and are dropped.
 */
export function answerSegments(
  answerText: string,
  stt: SttConfidence | null,
  corrected: boolean,
): SttSegment[] | null {
  if (!stt || corrected || stt.segments.length === 0) return null;
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
  const joined = normalize(stt.segments.map((seg) => seg.text).join(' '));
  return joined === normalize(answerText) ? stt.segments : null;
}

export function transcriptSourceOf(
  qa: Pick<QAEntry, 'feedback'>,
  corrections: TranscriptCorrection[],
): TranscriptSource {
  if (corrections.length > 0) return 'corrected';
  const source = String(asRecord(qa.feedback)?.transcript_source ?? '');
  return source === 'offline' ? 'offline' : 'live';
}

export function correctionsByQuestion(
  corrections: TranscriptCorrection[],
): Map<number, TranscriptCorrection[]> {
  const map = new Map<number, TranscriptCorrection[]>();
  corrections.forEach((correction) => {
    const list = map.get(correction.question_index) ?? [];
    list.push(correction);
    map.set(correction.question_index, list);
  });
  map.forEach((list) => list.sort((a, b) => a.corrected_at.localeCompare(b.corrected_at)));
  return map;
}

/* ───────────────────────── chapter speaker ───────────────────────── */

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 1);
}

/** Share of the sentence's words that also appear in the question text. */
export const AI_SENTENCE_OVERLAP = 0.6;

/**
 * Speaker of a chapter sentence: the server label when present (T3), else a
 * heuristic — a sentence mostly made of the question's own words is the AI
 * reading the question.
 */
export function chapterSpeaker(
  chapter: Pick<Chapter, 'sentence_text' | 'question_index'> & { speaker?: string | null },
  questionText: string | undefined,
): ChapterSpeaker {
  if (chapter.speaker === 'ai' || chapter.speaker === 'candidate') return chapter.speaker;
  if (!questionText) return 'candidate';
  const sentence = tokens(chapter.sentence_text ?? '');
  if (sentence.length < 3) return 'candidate';
  const question = new Set(tokens(questionText));
  const shared = sentence.filter((token) => question.has(token)).length;
  return shared / sentence.length >= AI_SENTENCE_OVERLAP ? 'ai' : 'candidate';
}

/* ───────────────────────── session duration ───────────────────────── */

/**
 * `interview_sessions.duration_seconds` is 0 for workflow-completed sessions
 * (workflow never fills it), so derive it from the timestamps when needed.
 */
export function sessionDurationSeconds(session: {
  duration_seconds?: number | null;
  started_at?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
} | null): number | null {
  if (!session) return null;
  const stored = num(session.duration_seconds);
  if (stored != null && stored > 0) return stored;
  const start = Date.parse(session.started_at ?? session.created_at ?? '');
  const end = Date.parse(session.completed_at ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.round((end - start) / 1000);
}
