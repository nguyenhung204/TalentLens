export type InterviewMediaType = 'video' | 'screen';

export interface ReserveInterviewMediaChunkInput {
  sessionId: string;
  mediaType: InterviewMediaType;
  questionIndex: number;
  chunkIndex: number;
  contentType: string;
}

export interface InterviewMediaChunkReservation {
  reservation_id: string;
  upload_url: string;
}

export interface VerifyInterviewMediaChunkInput {
  sessionId: string;
  reservationId: string;
  byteSize: number;
}

export interface FinalizeInterviewMediaInput {
  sessionId: string;
  questionIndex: number;
}

export interface SubmitInterviewAnswerInput {
  sessionId: string;
  questionIndex: number;
  questionId: string;
  turnId: string;
  submissionId: string;
  questionText: string;
  answerText: string;
  answerDurationMs: number;
  /** Recording-clock ms when the mic opened for this answer turn. */
  answerStartMs?: number | null;
}

export type EndpointingPath =
  | 'manual'
  | 'post_final_grace'
  | 'end_turn_safety'
  | 'max_listen'
  | 'no_answer';

/** Durable metadata stored in sessionStorage; never contains answer text. */
export interface PersistedAnswerSubmission {
  submissionId: string;
  turnId: string;
  questionId: string;
  questionIndex: number;
  questionText: string;
  answerDurationMs: number;
}

export type DurableSubmissionStatus =
  | 'pending'
  | 'delivering'
  | 'retry_wait'
  | 'signaled'
  | 'processed'
  | 'rejected';

export interface AnswerSubmissionRecovery {
  submission_id: string;
  turn_id: string;
  status: DurableSubmissionStatus;
  workflow_status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed' | null;
}

export type StartInterviewResult =
  | { ok: true }
  | {
      ok: false;
      status: number;
      message: string | null;
      /** Machine-readable reason, e.g. 'CAPACITY_FULL' (503). */
      code?: string;
      /** Seconds the server asks the client to wait before retrying. */
      retryAfterSec?: number;
    };

export type ResumeInterviewCheckpoint = InterviewSessionCheckpoint;

export type InterruptReason =
  | 'tab_hidden'
  | 'fullscreen_exit'
  | 'screen_share_stopped'
  | 'camera_stopped'
  | 'page_hide'
  | 'idle_timeout';

export interface InterruptInterviewInput {
  sessionId: string;
  reasons: InterruptReason[];
  questionIndex: number;
  clientTimestamp: number;
}

export interface InterviewInterruptResult {
  forfeited: boolean;
  attempts_remaining: number;
}

export interface RecordInterviewSignalInput {
  sessionId: string;
  questionIndex: number;
  signalType: string;
  value: Record<string, unknown>;
}

export interface InterviewSessionCheckpoint {
  session: {
    status: string;
    language_preference?: string | null;
    /** 'abandoned_timeout' when the server closed an idle session. */
    last_interrupt_reason?: string | null;
  };
  completed_qa: unknown[];
  current_question_index: number;
  /** Prescribed questions for this interview (at most 15); null when unknown. */
  total_questions?: number | null;
  attempts_remaining: number;
  interrupt_events: Array<{
    id: string;
    attempt_number: number;
    question_index: number;
    reasons: string[];
    created_at: string;
  }>;
  consent?: {
    has_consent: boolean;
    accepted_at: string | null;
  } | null;
}
