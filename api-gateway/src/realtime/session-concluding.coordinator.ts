import type { SessionConcludingPayload } from './interfaces';

export type ConcludingReason = 'handshake' | 'timeout' | 'system';

export type ConcludingSessionEntry = {
  userId: string;
  timer: ReturnType<typeof setTimeout>;
};

export type SessionConcludingHooks = {
  sendSessionConcluding: (
    userId: string,
    payload: SessionConcludingPayload,
  ) => void;
  requestTTS: (
    userId: string,
    sessionId: string,
    message: string,
    voiceId: string,
    questionId?: string,
  ) => void;
  onFinalize: (
    userId: string,
    sessionId: string,
    reason: ConcludingReason,
  ) => void;
};

/**
 * Owns the per-session concluding timer map and coordinates the
 * concluding → terminate handshake (client playback finished or TTL).
 */
export class SessionConcludingCoordinator {
  private readonly concludingSessions = new Map<
    string,
    ConcludingSessionEntry
  >();

  begin(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId: string,
    hooks: SessionConcludingHooks,
    questionId = '',
  ): void {
    this.clear(sessionId);
    const boundedTtl = Math.max(4000, fallbackTtlMs);
    hooks.sendSessionConcluding(userId, {
      sessionId,
      message,
      fallbackTtlMs: boundedTtl,
    });
    hooks.requestTTS(userId, sessionId, message, voiceId, questionId);
    const timer = setTimeout(() => {
      this.finalize(sessionId, 'timeout', hooks);
    }, boundedTtl);
    this.concludingSessions.set(sessionId, { userId, timer });
  }

  finalize(
    sessionId: string,
    reason: ConcludingReason,
    hooks: Pick<SessionConcludingHooks, 'onFinalize'>,
  ): void {
    const pending = this.concludingSessions.get(sessionId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.concludingSessions.delete(sessionId);
    hooks.onFinalize(pending.userId, sessionId, reason);
  }

  /** Cancel a pending concluding timer without terminating (disconnect / complete). */
  clear(sessionId: string): void {
    const pending = this.concludingSessions.get(sessionId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.concludingSessions.delete(sessionId);
  }
}
