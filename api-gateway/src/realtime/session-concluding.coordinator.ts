import type { SessionConcludingPayload } from './interfaces';

export type ConcludingReason = 'handshake' | 'timeout' | 'system';

export type ConcludingSessionEntry = {
  userId: string;
  timer: ReturnType<typeof setTimeout>;
  /** Closing turn whose playback completes the handshake ('' = unknown). */
  questionId: string;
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
 * concluding → terminate handshake (client playback_finished or TTL).
 *
 * Timer discipline (fixes closing-phrase truncation):
 *   begin()          — sends session:concluding + starts TTS synthesis.
 *                      Does NOT start the TTL timer yet because the audio has
 *                      not left the server.
 *   armFallbackTimer — called by TtsPlaybackService.onEnd() once all audio
 *                      bytes have been sent to the browser. The TTL starts from
 *                      that point so it represents actual playback time, not
 *                      the sum of synthesis + delivery + playback.
 *
 * If the client sends tts:playback_finished before the TTL fires,
 * finalize() cancels the timer and terminates cleanly.
 *
 * If armFallbackTimer is never called (TTS errors out), the ErrorTtl fires
 * instead (generous: text-speed estimate so UX degrades gracefully).
 */

/** How long to wait after gRPC onEnd before forcing termination (covers client
 *  jitter buffer + slow network last-mile). */
const POST_STREAM_PLAYBACK_PAD_MS = 4_500;
/** Minimum total TTL — covers scenarios where onEnd fires very quickly. */
const MIN_FALLBACK_TTL_MS = 4_000;
/** Error path: use this TTL if TTS never streamed anything. */
const ERROR_TTL_MS = 8_000;
const FINALIZED_DEDUP_TTL_MS = 5 * 60_000;

export class SessionConcludingCoordinator {
  private readonly concludingSessions = new Map<
    string,
    ConcludingSessionEntry
  >();
  private readonly finalizedSessions = new Set<string>();

  /**
   * begin() - Start the concluding handshake for a session.
   * Returns true if the session was already concluded, false if we started a new concluding phase.
   * This is idempotent: calling begin() multiple times on the same session is safe.
   */
  begin(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId: string,
    hooks: SessionConcludingHooks,
    questionId = '',
  ): boolean {
    if (
      this.concludingSessions.has(sessionId) ||
      this.finalizedSessions.has(sessionId)
    ) {
      // Already in concluding phase for this session
      // Don't send duplicate concluding event or request duplicate TTS
      return true;
    }

    // Send the event to the client immediately (displays the closing message in
    // the UI) but do NOT start the TTL yet — audio has not been sent yet.
    hooks.sendSessionConcluding(userId, {
      sessionId,
      message,
      fallbackTtlMs: Math.max(MIN_FALLBACK_TTL_MS, fallbackTtlMs),
      // Echoed back in tts:playback_finished to complete the handshake.
      ...(questionId ? { questionId } : {}),
    });
    hooks.requestTTS(userId, sessionId, message, voiceId, questionId);
    // Arm an error-path timer: if TTS errors / onEnd never fires within a
    // generous window the session is still terminated.
    const errorTimer = setTimeout(
      () => {
        this.finalize(sessionId, 'timeout', hooks);
      },
      Math.max(ERROR_TTL_MS, fallbackTtlMs + 5_000),
    );
    this.concludingSessions.set(sessionId, {
      userId,
      timer: errorTimer,
      questionId,
    });
    return false;
  }

  /** True between begin() and finalize()/clear(). */
  isActive(sessionId: string): boolean {
    return this.concludingSessions.has(sessionId);
  }

  /**
   * Client playback_finished. Only the closing turn's playback completes the
   * handshake: a late playback_finished for the previous question (whose TTS
   * was still playing when concluding began) must not cut the goodbye short.
   * The fallback timers still terminate the session if no match arrives.
   */
  finalizeHandshake(
    sessionId: string,
    playedQuestionId: string | undefined,
    hooks: Pick<SessionConcludingHooks, 'onFinalize'>,
  ): boolean {
    const entry = this.concludingSessions.get(sessionId);
    if (!entry) return false;
    if (entry.questionId && entry.questionId !== playedQuestionId) return false;
    this.finalize(sessionId, 'handshake', hooks);
    return true;
  }

  /**
   * Called by TtsPlaybackService when the gRPC stream finishes sending audio.
   * Replaces the error-path timer with a tighter one that accounts for actual
   * playback time (audio duration + client jitter buffer + network).
   *
   * @param audioMs  Estimated milliseconds of audio just sent (word × 420ms).
   */
  armFallbackTimer(
    sessionId: string,
    audioMs: number,
    hooks: Pick<SessionConcludingHooks, 'onFinalize'>,
  ): void {
    const entry = this.concludingSessions.get(sessionId);
    if (!entry) return;
    clearTimeout(entry.timer);
    const ttl = Math.max(
      MIN_FALLBACK_TTL_MS,
      audioMs + POST_STREAM_PLAYBACK_PAD_MS,
    );
    entry.timer = setTimeout(() => {
      this.finalize(sessionId, 'timeout', hooks);
    }, ttl);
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
    this.finalizedSessions.add(sessionId);
    setTimeout(
      () => this.finalizedSessions.delete(sessionId),
      FINALIZED_DEDUP_TTL_MS,
    );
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
