/**
 * Pure vocabulary and rules for the Workflow Service events the gateway
 * consumes: topic names, payload shapes and the decisions that need no I/O.
 */

/**
 * Receipt status the workflow reports for a submitted answer. Intentionally
 * mirrors database/repositories/answer-submission.repository.ts: domain must
 * not import database and database must not import feature modules, so the
 * two stay structurally identical (assignable both ways).
 */
export type WorkflowSubmissionStatus =
  | 'accepted'
  | 'duplicate'
  | 'STALE_TURN'
  | 'failed';

export const TOPIC_QUESTION_GENERATED = 'workflow.question_generated';
export const TOPIC_EVALUATION_COMPLETED = 'workflow.evaluation_completed';
export const TOPIC_STEP_FAILED = 'workflow.step_failed';
export const TOPIC_ANSWER_PROCESSED = 'workflow.answer_processed';

export const WORKFLOW_EVENT_TOPICS = [
  TOPIC_QUESTION_GENERATED,
  TOPIC_EVALUATION_COMPLETED,
  TOPIC_STEP_FAILED,
  TOPIC_ANSWER_PROCESSED,
] as const;

/**
 * Represents a question generated event published by the Workflow Service
 * when a new interview question is produced by the AI Service.
 */
export interface QuestionGeneratedEvent {
  sessionId: string;
  userId: string;
  questionId: string;
  turnId: string;
  questionText: string;
  topic?: string;
  difficultyLevel?: string;
  languagePreference?: string;
}

/**
 * Represents an evaluation completed event published by the Workflow Service
 * when a candidate's answer has been evaluated by the AI Service.
 */
export interface EvaluationCompletedEvent {
  sessionId: string;
  userId: string;
  questionId: string;
  score: number;
  feedback: string;
  strengths?: string[];
  weaknesses?: string[];
}

/**
 * Workflow aborted after activity retries exhausted (AI down, etc.).
 * Must NOT be treated as a successful interview completion.
 */
export interface WorkflowStepFailedEvent {
  workflowId?: string;
  sessionId?: string;
  step?: string;
  phase?: string;
  error?: string;
  languagePreference?: string;
}

export interface AnswerProcessedEvent {
  sessionId: string;
  userId?: string;
  submissionId: string;
  questionId?: string;
  turnId: string;
  status: WorkflowSubmissionStatus;
  appliedAction?: string;
}

/**
 * Accepted turns the workflow did not treat as an answer: an interaction
 * (meta) turn, or a spoken repeat / need-time request (voice-intent fast
 * path). "repeat_after_answer" / "hold_after_answer" carry a partial answer
 * and are promoted as usual.
 */
const NON_ANSWER_ACTIONS = new Set(['meta', 'repeat', 'hold']);

export function isNonAnswerAction(appliedAction?: string): boolean {
  return NON_ANSWER_ACTIONS.has((appliedAction ?? '').trim().toLowerCase());
}

/** BIGINT arrives from pg as a string; null when absent/invalid. */
export function toAnswerStartMs(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

const ANSWER_PROCESSED_STATUSES = [
  'accepted',
  'duplicate',
  'STALE_TURN',
  'failed',
];

export function isKnownAnswerProcessedStatus(status: unknown): boolean {
  return ANSWER_PROCESSED_STATUSES.includes(status as string);
}

/**
 * Route by language: VI -> VieNeu (bilingual code-switching for tech terms),
 * EN -> Piper (native English voice).
 */
export function resolveVoiceId(languagePreference?: string): string {
  return languagePreference === 'vi' || languagePreference === 'en'
    ? languagePreference
    : 'default';
}

/** Rough TTS duration of the closing line, used to time the teardown. */
export function estimateClosingTtsMs(questionText: string): number {
  const words = questionText.split(/\s+/).filter(Boolean).length;
  return Math.max(2500, words * 420);
}

/** The session a failed step belongs to; legacy events carry only workflowId. */
export function resolveStepFailedSessionId(
  event: WorkflowStepFailedEvent,
): string | null {
  if (event.sessionId) {
    return event.sessionId;
  }
  // Legacy events / fallback: workflowId is "interview-{sessionId}".
  const wf = event.workflowId ?? '';
  const match = /^interview-(.+)$/.exec(wf);
  return match?.[1] ?? null;
}
