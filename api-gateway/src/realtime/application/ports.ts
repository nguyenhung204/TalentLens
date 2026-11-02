/** Workflow-signalling port the realtime use-cases depend on (implemented by GrpcClientService). */
export interface WorkflowSignalPort {
  callNotifyCandidateEvent(request: {
    sessionId: string;
    eventType: string;
  }): Promise<unknown>;
  callSubmitAnswer(request: {
    sessionId: string;
    questionId: string;
    turnId: string;
    answerText: string;
    answerAudioPath: string;
    answerDurationMs: number;
    conversationalContext: string;
    contextSource: string;
    contextConfidence: number;
    submissionId: string;
  }): Promise<unknown>;
}

export interface RealtimeLogger {
  log(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export type AckResult = { acknowledged: boolean; error?: string };

/** Session read port (implemented by SessionQueryService). */
export interface SessionLookupPort {
  getSession(sessionId: string): Promise<any>;
}
