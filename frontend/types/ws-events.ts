export interface TranscriptPayload {
  text: string;
  isFinal: boolean;
}

export interface SessionQuestionPayload {
  questionText: string;
  questionId: string;
  topic?: string;
}

export interface SessionEvaluationPayload {
  score: number;
  feedback: string;
}

export interface StreamStatusPayload {
  status: 'connected' | 'buffering' | 'disconnected';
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
  status: 'accepted' | 'duplicate' | 'stale' | 'failed';
  appliedAction?: string;
}

export interface SessionConcludingPayload {
  sessionId: string;
  message: string;
  fallbackTtlMs: number;
}

export interface SessionTerminatedPayload {
  sessionId: string;
  reason: 'handshake' | 'timeout' | 'system';
}
