export interface SessionResults {
  sessionId: string;
  overallScore: number;
  durationSeconds: number;
  scores: QAResult[];
  summary: Record<string, unknown>;
}

export interface QAResult {
  questionIndex: number;
  questionText: string;
  answerText: string;
  score: number;
  feedback: Record<string, unknown>;
}
