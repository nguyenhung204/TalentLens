import { SessionInterruptedPayload, SessionResumedPayload } from '../realtime/interfaces';

/**
 * Write-side WebSocket notifications used by interview domain services.
 * Implemented by RealtimeGateway; injected via SESSION_REALTIME_NOTIFIER
 * to avoid InterviewService ↔ RealtimeGateway circular imports.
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
