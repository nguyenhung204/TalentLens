import type { MutableRefObject } from 'react';
import type {
  EndpointingPath,
  PersistedAnswerSubmission,
} from '@/features/interviews/types';
import type { SessionQuestion } from '@/types/session';

export type { EndpointingPath, PersistedAnswerSubmission } from '@/features/interviews/types';

/** In-memory retry payload. Persisted storage intentionally omits answer text. */
export interface TrackedAnswerSubmission extends PersistedAnswerSubmission {
  answerText: string;
  retryable: boolean;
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
