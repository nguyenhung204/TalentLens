export interface TranscriptPayload {
  text: string;
  isFinal: boolean;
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

export interface TtsStreamPayload {
  sessionId: string;
  streamId: number;
  status: 'started' | 'ended';
}

export interface StreamDataLossPayload {
  droppedBytes: number;
}

/** Client -> gateway: the room is active again after a pause (acked). */
export interface SessionResumeReadyPayload {
  sessionId: string;
  turnId?: string | null;
  /** The candidate's last answer is still being processed: do not re-ask. */
  awaitingResponse?: boolean;
}

export interface SessionResumeReadyAck {
  acknowledged: boolean;
  replayed?: 'pending' | 'last_delivered' | 'none';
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
  status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed';
  /** `wait`: the workflow said nothing, so the client must reopen the turn. */
  appliedAction?: string;
}

export interface SessionConcludingPayload {
  sessionId: string;
  message: string;
  fallbackTtlMs: number;
  /** Closing turn id; echoed in tts:playback_finished to finalize the handshake. */
  questionId?: string;
}

export interface SessionTerminatedPayload {
  sessionId: string;
  reason: 'handshake' | 'timeout' | 'system';
}
