import {
  SessionInterruptedPayload,
  SessionResumedPayload,
  SessionTerminatedPayload,
} from '../realtime/interfaces';

/**
 * Write-side WebSocket notifications used by interview domain services.
 * Implemented by RealtimeGateway; injected via SESSION_REALTIME_NOTIFIER
 * to avoid the interview use-cases/InterviewController ↔ RealtimeGateway circular imports.
 */
export interface SessionRealtimeNotifier {
  sendSessionProcessing(userId: string, sessionId: string): void;
  ensureTtsSuspended(sessionId: string): void;
  sendSessionInterrupted(
    userId: string,
    payload: SessionInterruptedPayload,
  ): void;
  sendSessionResumed(userId: string, payload: SessionResumedPayload): void;
  beginSessionConcluding(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId?: string,
    questionId?: string,
  ): void;
}

export const SESSION_REALTIME_NOTIFIER = Symbol('SESSION_REALTIME_NOTIFIER');

export interface GeneratedQuestionDelivery {
  questionText: string;
  questionId: string;
  turnId: string;
  topic?: string;
  voiceId: string;
}

/**
 * Port used by Kafka workflow consumers. The consumer owns Kafka semantics;
 * the realtime adapter owns WebSocket/TTS/Redis delivery details.
 */
export interface WorkflowRealtimeNotifier {
  cacheSessionQuestion(
    sessionId: string,
    question: GeneratedQuestionDelivery,
  ): Promise<'created' | 'pending_same' | 'delivered'>;
  isTtsSuspended(sessionId: string): boolean;
  beginSessionConcluding(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId?: string,
    questionId?: string,
  ): void;
  sendSessionQuestion(
    userId: string,
    questionText: string,
    questionId: string,
    turnId: string,
    topic?: string,
  ): void;
  requestTTS(
    userId: string,
    sessionId: string,
    text: string,
    voiceId?: string,
    questionId?: string,
    turnId?: string,
  ): void;
  sendSessionEvaluation(userId: string, score: number, feedback: string): void;
  sendTurnProcessed(
    userId: string,
    payload: {
      sessionId: string;
      submissionId: string;
      turnId: string;
      status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed';
      appliedAction?: string;
    },
  ): void;
  sendSessionTerminated(
    userId: string,
    payload: SessionTerminatedPayload,
  ): void;
}

export const WORKFLOW_REALTIME_NOTIFIER = Symbol('WORKFLOW_REALTIME_NOTIFIER');
