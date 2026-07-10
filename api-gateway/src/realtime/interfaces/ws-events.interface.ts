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
