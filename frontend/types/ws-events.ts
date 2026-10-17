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

export interface SessionProcessingPayload {
  sessionId: string;
}

export interface SessionTurnProcessedPayload {
  sessionId: string;
  submissionId: string;
  status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed';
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
