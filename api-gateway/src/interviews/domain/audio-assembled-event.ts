import { finiteOrNull } from './audio-assembled-transcript';

/**
 * Pure model of the `audio.assembled` event from the AI Service and the rules
 * that map its question id onto an interview_qa row.
 */

/**
 * Payload shape for audio.assembled events from the AI Service.
 * The AI Service publishes snake_case keys; camelCase is accepted for
 * backwards compatibility with older producers.
 */
export interface AudioAssembledEvent {
  event_id?: string;
  sessionId: string;
  questionId: string;
  turnId: string;
  minioPath: string;
  durationMs?: number;
  cadence?: Record<string, unknown>;
  offlineTranscript?: string;
  /** Live STT confidence summary (ai-service `stt`). */
  stt?: Record<string, unknown>;
  clipRatio: number | null;
  clipped: boolean;
}

/** Normalize a raw Kafka payload (snake_case or camelCase) into AudioAssembledEvent. */
export function normalizeAudioAssembledEvent(
  raw: Record<string, unknown>,
): AudioAssembledEvent {
  const cadenceRaw = raw.cadence;
  const sttRaw = raw.stt;
  const clipRaw = raw.clipRatio ?? raw.clip_ratio;
  return {
    event_id: (raw.event_id ?? raw.eventId) as string | undefined,
    sessionId: (raw.sessionId ?? raw.session_id) as string,
    questionId: (raw.questionId ?? raw.question_id) as string,
    turnId: (raw.turnId ?? raw.turn_id) as string,
    minioPath: (raw.minioPath ?? raw.minio_path) as string,
    durationMs: (raw.durationMs ?? raw.duration_ms) as number | undefined,
    cadence:
      cadenceRaw && typeof cadenceRaw === 'object' && !Array.isArray(cadenceRaw)
        ? (cadenceRaw as Record<string, unknown>)
        : undefined,
    offlineTranscript: (raw.offlineTranscript ?? raw.offline_transcript) as
      | string
      | undefined,
    stt:
      sttRaw && typeof sttRaw === 'object' && !Array.isArray(sttRaw)
        ? (sttRaw as Record<string, unknown>)
        : undefined,
    clipRatio: finiteOrNull(clipRaw),
    clipped: raw.clipped === true,
  };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** questionId is a UUID: it is the interview_qa row id. */
export function isQaRowId(questionId: string): boolean {
  return UUID_REGEX.test(questionId);
}

/** A pure integer question id is a question_index. */
export function numericQuestionIndex(questionId: string): number | null {
  return /^\d+$/.test(questionId) ? parseInt(questionId, 10) : null;
}

/**
 * Campaign bank ids: workflow emits hr-q-{QuestionIndex} where index 0 is
 * greeting and real questions start at 1 — match that index directly.
 */
export function hrQuestionIndex(questionId: string): number | null {
  const match = /^hr-q-(\d+)$/i.exec(questionId);
  return match ? parseInt(match[1], 10) : null;
}

/**
 * True when the id still looks like a soft-turn that failed to strip down to
 * its main question id (avoid stealing another question's slot).
 */
export function looksLikeUnstrippedSoftTurn(
  rawQuestionId: string,
  mainQuestionId: string,
): boolean {
  return (
    /-(?:encourage|clarify|redirect|followup|confirm)-\d+$/i.test(
      rawQuestionId,
    ) && mainQuestionId === rawQuestionId
  );
}
