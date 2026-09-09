export interface SessionQuestion {
  questionId: string;
  turnId: string;
  questionText: string;
  receivedAt: number; // timestamp
  topic?: string;
}

export interface SessionEvaluation {
  score: number; // numeric score
  feedback: string; // text feedback
  questionId: string;
}

export interface TranscriptEntry {
  text: string;
  timestamp: number;
  isFinal: boolean;
}
