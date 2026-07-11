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
