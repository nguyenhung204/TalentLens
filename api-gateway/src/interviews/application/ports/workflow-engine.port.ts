export interface WorkflowStartParams {
  sessionId: string;
  userId: string;
  jdId: string;
  cvId: string;
  languagePreference: string;
  hasCv: boolean;
}

/**
 * Port to the interview workflow engine (Temporal behind workflow-service).
 * Use-cases depend on this contract, never on gRPC.
 */
export interface WorkflowEngine {
  /**
   * Make sure a workflow exists for the session. Resolves when it was started
   * or is already running; rejects when the engine is unreachable/failing.
   */
  ensureStarted(params: WorkflowStartParams): Promise<void>;
  /** Tell the running workflow the candidate ended the session. */
  signalCandidateEnd(sessionId: string): Promise<void>;
}

export const WORKFLOW_ENGINE = Symbol('WORKFLOW_ENGINE');
