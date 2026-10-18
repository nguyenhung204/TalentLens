import type { MutableRefObject } from 'react';
import type {
  EndpointingPath,
  PersistedAnswerSubmission,
} from '@/features/interviews/types';
import type { SessionQuestion } from '@/types/session';

export type { EndpointingPath, PersistedAnswerSubmission } from '@/features/interviews/types';

/** Recording-clock ms (proctor pauses excluded) when the mic opened for a turn. */
export interface AnswerStartMark {
  turnId: string;
  elapsedMs: number;
}

/** The mark's ms when it belongs to ``turnId``; null otherwise (stale turn). */
export function answerStartMsForTurn(
  mark: AnswerStartMark | null | undefined,
  turnId: string,
): number | null {
  if (!mark || mark.turnId !== turnId) return null;
  return Number.isFinite(mark.elapsedMs)
    ? Math.max(0, Math.floor(mark.elapsedMs))
    : null;
}

/** In-memory retry payload. Persisted storage intentionally omits answer text. */
export interface TrackedAnswerSubmission extends PersistedAnswerSubmission {
  answerText: string;
  retryable: boolean;
  /** Same value on retry so the gateway payload hash stays identical. */
  answerStartMs?: number | null;
}

/** Shared mutable state coordinated by transcript, endpointing, and socket handlers. */
export interface InterviewAnswerSubmitRefs {
  submittedTurnIdsRef: MutableRefObject<Set<string>>;
  noAnswerSentForTurnRef: MutableRefObject<string | null>;
  isProcessingRef: MutableRefObject<boolean>;
  answerBufferRef: MutableRefObject<string>;
  latestPartialRef: MutableRefObject<string>;
  hasSubstantiveSpeechRef: MutableRefObject<boolean>;
  mainQuestionRef: MutableRefObject<SessionQuestion | null>;
  lastFinalAtRef: MutableRefObject<number | null>;
  endpointingPathRef: MutableRefObject<EndpointingPath>;
  postStartedAtRef: MutableRefObject<number | null>;
  postQuestionIdRef: MutableRefObject<string | null>;
  firstTtsLoggedForPostRef: MutableRefObject<boolean>;
  lastAnswerSubmissionRef: MutableRefObject<TrackedAnswerSubmission | null>;
  processingRetryUsedRef: MutableRefObject<string | null>;
  silentEncouragedMainTurnRef: MutableRefObject<Map<string, number>>;
  armProcessingSafetyRef: MutableRefObject<() => void>;
}
