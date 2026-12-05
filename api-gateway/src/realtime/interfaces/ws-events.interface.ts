/**
 * WebSocket event payload interfaces for the Realtime Gateway.
 */

export interface TranscriptPayload {
  text: string;
  isFinal: boolean;
  /** Main listening turn that produced this STT event. */
  questionId?: string;
  turnId?: string;
}

export interface SessionQuestionPayload {
  questionText: string;
  questionId: string;
  turnId: string;
  topic?: string;
}

export interface SessionEvaluationPayload {
  score: number;
  feedback: string;
}

export interface StreamStatusPayload {
  status: 'connected' | 'buffering' | 'checking_microphone' | 'disconnected';
}

/** Explicit lifecycle; packet gaps do not imply an utterance has ended. */
export interface TtsStreamPayload {
  sessionId: string;
  streamId: number;
  status: 'started' | 'ended';
}

export interface StreamDataLossPayload {
  droppedBytes: number;
}

export interface SessionInterruptedPayload {
  sessionId: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  attemptsRemaining: number;
  forfeited: boolean;
  reasons: string[];
  questionIndex: number;
}

export interface SessionResumedPayload {
  sessionId: string;
  currentQuestionIndex: number;
  attemptsRemaining: number;
}

/** Client -> gateway: the room is active again after a pause. */
export interface SessionResumeReadyPayload {
  sessionId: string;
  turnId?: string | null;
  /** The candidate's last answer is still being processed: do not re-ask. */
  awaitingResponse?: boolean;
}

export interface SessionResumeReadyAck {
  acknowledged: boolean;
  replayed: 'pending' | 'last_delivered' | 'none';
}

/** Client -> gateway: the candidate pressed Finish; release held-back finals. */
export interface AnswerFinalizePayload {
  sessionId: string;
  turnId: string;
}

export interface AnswerFinalizeAck {
  flushed: boolean;
}

export interface SessionProcessingPayload {
  sessionId: string;
}

export interface SessionTurnProcessedPayload {
  sessionId: string;
  submissionId: string;
  turnId: string;
  status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed';
  appliedAction?: string;
}

export interface SessionConcludingPayload {
  sessionId: string;
  message: string;
  fallbackTtlMs: number;
  /** Closing turn id; the client echoes it in tts:playback_finished. */
  questionId?: string;
}

export interface SessionTerminatedPayload {
  sessionId: string;
  reason: 'handshake' | 'timeout' | 'system';
}

export interface AuthenticatedSocket {
  id: string;
  userId: string;
  sessionId?: string;
  handshake: {
    query: Record<string, string>;
    headers: Record<string, string>;
    auth?: Record<string, string>;
  };
}
