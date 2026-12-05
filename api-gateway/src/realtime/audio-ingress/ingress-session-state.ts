import type { AudioFlowController } from '../audio-flow-controller';
import type { ProvisionalTranscriptEvidence } from '../transcript-final-gate';
import { clearAssembledEmitsForSession } from '../audio-assembled-dedupe';

/** A short final drained from the coalesce buffer, ready to be emitted. */
export type CoalescedFinal = {
  text: string;
  turnId: string | undefined;
  /** Only set when the buffered turn is still the active listening turn. */
  questionId: string | undefined;
};

/**
 * Per-session live-STT state owned by AudioIngressService. Pure in-memory
 * container: no transport, no NestJS, no scheduling (disconnect timers are
 * stored here but created/cleared by the service). Turn-bound maps are keyed
 * `sessionId:turnId` (see `turnKey`), session-bound maps by `sessionId`.
 */
export class IngressSessionState {
  readonly controllers = new Map<string, AudioFlowController>();
  readonly listeningQuestionBySession = new Map<string, string>();
  readonly listeningTurnBySession = new Map<string, string>();
  // A partial can aid a cautious conversational repair, but it must never be
  // merged into (and promoted as) a submitted final answer.
  readonly finalCoalesceBySession = new Map<string, string>();
  readonly provisionalEvidenceBySession = new Map<
    string,
    ProvisionalTranscriptEvidence
  >();
  readonly assembledEmits = new Map<string, number>();
  readonly userBySession = new Map<string, string>();
  readonly partialCountBySession = new Map<string, number>();
  readonly disconnectCleanupTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  turnKey(sessionId: string, turnId: string): string {
    return `${sessionId}:${turnId}`;
  }

  /** Active listening turn of the session, or '' when it is not listening. */
  activeTurnId(sessionId: string): string {
    return this.listeningTurnBySession.get(sessionId) ?? '';
  }

  /**
   * A callback bound to `turnId` is stale once the session rotated to another
   * turn. Legacy callers without a turn (`''`) are never considered stale.
   */
  isStaleTurn(sessionId: string, turnId: string): boolean {
    return !!turnId && this.listeningTurnBySession.get(sessionId) !== turnId;
  }

  /**
   * Start listening on a new main question/turn. A provisional fragment
   * belongs only to its current main question, so turn-bound buffers go first.
   */
  beginTurn(
    sessionId: string,
    userId: string,
    questionId: string,
    turnId: string,
  ): void {
    this.clearTurnBoundState(sessionId);
    this.listeningQuestionBySession.set(sessionId, questionId);
    this.listeningTurnBySession.set(sessionId, turnId);
    this.userBySession.set(sessionId, userId);
  }

  /** Drop every turn-keyed buffer (`sessionId:*`) of the session. */
  clearTurnBoundState(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of this.finalCoalesceBySession.keys())
      if (key.startsWith(prefix)) this.finalCoalesceBySession.delete(key);
    for (const key of this.provisionalEvidenceBySession.keys())
      if (key.startsWith(prefix)) this.provisionalEvidenceBySession.delete(key);
    for (const key of this.partialCountBySession.keys())
      if (key.startsWith(prefix)) this.partialCountBySession.delete(key);
  }

  /**
   * Drain every short final still held in the coalesce buffer for the session,
   * in insertion order. The buffer is keyed per turn, so each entry keeps its
   * own turnId; the question id is attached only for the active turn (clients
   * drop a stale turn if they have already moved on).
   */
  flushCoalesced(sessionId: string): CoalescedFinal[] {
    const prefix = `${sessionId}:`;
    const activeTurnId = this.listeningTurnBySession.get(sessionId);
    const drained: CoalescedFinal[] = [];
    for (const [key, buffered] of [...this.finalCoalesceBySession]) {
      if (!key.startsWith(prefix)) continue;
      this.finalCoalesceBySession.delete(key);
      const text = buffered.trim();
      if (!text) continue;
      const turnId = key.slice(prefix.length);
      const questionId =
        turnId && turnId === activeTurnId
          ? this.listeningQuestionBySession.get(sessionId)
          : undefined;
      drained.push({ text, turnId: turnId || undefined, questionId });
    }
    return drained;
  }

  /** The short final held back for one turn, without draining it. */
  peekCoalescedTurn(sessionId: string, turnId: string): string | undefined {
    const text = this.finalCoalesceBySession
      .get(this.turnKey(sessionId, turnId))
      ?.trim();
    return text || undefined;
  }

  /**
   * Drain the short final held back for exactly one turn (the candidate pressed
   * Finish). Other turns' buffers are untouched; the question id is attached
   * only when the turn is still the active listening turn.
   */
  flushCoalescedTurn(
    sessionId: string,
    turnId: string,
  ): CoalescedFinal | undefined {
    const key = this.turnKey(sessionId, turnId);
    const buffered = this.finalCoalesceBySession.get(key);
    this.finalCoalesceBySession.delete(key);
    const text = buffered?.trim();
    if (!text) return undefined;
    return {
      text,
      turnId,
      questionId:
        turnId === this.listeningTurnBySession.get(sessionId)
          ? this.listeningQuestionBySession.get(sessionId)
          : undefined,
    };
  }

  /**
   * Forget every map entry of the session. Disposing the flow controller and
   * ending the gRPC stream stay with the service (they are side effects).
   */
  forgetSession(sessionId: string): void {
    this.controllers.delete(sessionId);
    this.listeningQuestionBySession.delete(sessionId);
    this.listeningTurnBySession.delete(sessionId);
    this.clearTurnBoundState(sessionId);
    this.userBySession.delete(sessionId);
    clearAssembledEmitsForSession(this.assembledEmits, sessionId);
  }
}
