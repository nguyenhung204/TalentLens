/**
 * WebSocket event payload interfaces for the Realtime Gateway.
 */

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
