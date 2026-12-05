import { Injectable, Logger } from '@nestjs/common';
import { AudioFlowController, FlowState } from './audio-flow-controller';
import { AudioStreamManager } from './audio-stream-manager';
import {
  getStableConversationalContext,
  type ConversationalContext,
} from './transcript-final-gate';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from './domain/listening-question';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { SessionActivityTracker } from './session-activity-tracker';
import type { AudioUplinkFormat } from './audio-stream-metadata';
import { IngressSessionState } from './audio-ingress/ingress-session-state';
import {
  createCallbacks,
  ensureFlowController,
  type IngressCallbackDeps,
} from './audio-ingress/ingress-callbacks';

const configuredDisconnectGraceMs = Number(
  process.env.REALTIME_DISCONNECT_GRACE_MS,
);
const DISCONNECT_GRACE_MS =
  Number.isFinite(configuredDisconnectGraceMs) &&
  configuredDisconnectGraceMs >= 1_000
    ? Math.floor(configuredDisconnectGraceMs)
    : 15_000;

/** Owns per-session live-STT state (see `audio-ingress/`); no Socket.IO transport. */
@Injectable()
export class AudioIngressService {
  private readonly logger = new Logger(AudioIngressService.name);
  private readonly state = new IngressSessionState();
  private readonly deps: IngressCallbackDeps;

  constructor(
    private readonly streams: AudioStreamManager,
    private readonly events: RealtimeEventEmitter,
    // Optional so specs can build the service without the tracker.
    private readonly activity?: SessionActivityTracker,
  ) {
    this.deps = {
      state: this.state,
      streams,
      events,
      activity,
      logger: this.logger,
      handleFlowControl: (s, signal) => this.handleFlowControl(s, signal),
    };
  }

  handleChunk(
    sessionId: string,
    userId: string,
    chunk: Buffer,
    languagePreference?: string,
    sttHotwords?: string[],
  ): void {
    this.cancelDisconnectCleanup(sessionId);
    ensureFlowController(
      this.deps,
      sessionId,
      userId,
      languagePreference,
      sttHotwords,
    ).handleChunk(chunk);
  }

  rotateListening(
    sessionId: string,
    userId: string,
    rawQuestionId: string,
    languagePreference?: string,
    sttHotwords?: string[],
    turnId?: string,
  ): void {
    this.cancelDisconnectCleanup(sessionId);
    const questionId = toMainListeningQuestionId(rawQuestionId);
    if (!questionId || isNonAnswerListeningId(questionId)) return;
    // Required for production events; the fallback keeps isolated unit callers
    // compatible while every external workflow payload now supplies turnId.
    const liveTurnId = turnId || `${sessionId}:legacy:${questionId}`;
    if (this.state.activeTurnId(sessionId) === liveTurnId) return;
    this.state.beginTurn(sessionId, userId, questionId, liveTurnId);
    const callbacks = createCallbacks(this.deps, sessionId, userId, liveTurnId);
    // The explicit turnId is forwarded only when the caller supplied one.
    const args: Parameters<AudioStreamManager['rotateListeningStream']> = [
      sessionId,
      questionId,
      callbacks,
      languagePreference,
      sttHotwords,
    ];
    if (turnId) args.push(liveTurnId);
    this.streams.rotateListeningStream(...args);
    ensureFlowController(
      this.deps,
      sessionId,
      userId,
      languagePreference,
      sttHotwords,
    );
  }

  handleFlowControl(sessionId: string, signal: FlowState): void {
    const controller = this.state.controllers.get(sessionId);
    if (!controller) return;
    controller.handleFlowSignal(signal);
    const userId = this.state.userBySession.get(sessionId);
    const status = signal === FlowState.WAIT ? 'buffering' : 'connected';
    if (userId) this.events.streamStatus(userId, status);
  }

  pauseInactivity(sessionId: string): void {
    this.state.controllers.get(sessionId)?.pauseInactivityDetection();
  }

  resumeInactivity(sessionId: string): void {
    this.state.controllers.get(sessionId)?.resumeInactivityDetection();
  }

  getFlowController(sessionId: string): AudioFlowController | undefined {
    return this.state.controllers.get(sessionId);
  }

  getStableConversationalContext(
    sessionId: string,
    turnId = this.state.activeTurnId(sessionId),
    clear = false,
  ): ConversationalContext | null {
    return getStableConversationalContext(
      this.state.turnKey(sessionId, turnId),
      this.state.provisionalEvidenceBySession,
      clear,
    );
  }

  /** Active listening turn (empty when the session is not listening). */
  activeTurnId(sessionId: string): string {
    return this.state.activeTurnId(sessionId);
  }

  /** Short final held back for a turn, or undefined. Does not drain it. */
  peekCoalescedFinal(sessionId: string, turnId: string): string | undefined {
    return this.state.peekCoalescedTurn(sessionId, turnId);
  }

  /**
   * Candidate pressed Finish: emit the short final held back for exactly this
   * turn now. Returns whether a final was emitted.
   */
  flushCoalescedTurn(
    sessionId: string,
    userId: string,
    turnId: string,
  ): boolean {
    const f = this.state.flushCoalescedTurn(sessionId, turnId);
    if (!f) return false;
    this.events.transcript(userId, f.text, true, f.questionId, f.turnId);
    return true;
  }

  /** A rejected final remains unverified; never flush it after no_answer. */
  discardUnacceptedFinals(
    sessionId: string,
    turnId = this.state.activeTurnId(sessionId),
  ): void {
    const key = this.state.turnKey(sessionId, turnId);
    this.state.finalCoalesceBySession.delete(key);
  }

  /** Reconnect grace window, then release local maps (Temporal stays authoritative). */
  deferSessionCleanup(sessionId: string): void {
    if (this.state.disconnectCleanupTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.state.disconnectCleanupTimers.delete(sessionId);
      this.logger.log(
        `[turn] realtime_cleanup session=${sessionId} reason=disconnect_grace_expired`,
      );
      this.clearSession(sessionId);
    }, DISCONNECT_GRACE_MS);
    timer.unref?.();
    this.state.disconnectCleanupTimers.set(sessionId, timer);
  }

  resumeSession(sessionId: string): void {
    this.cancelDisconnectCleanup(sessionId);
  }

  /** Declared mic container from session:join (contract P1), sent as x-audio-format. */
  setAudioFormat(
    sessionId: string,
    format: AudioUplinkFormat | undefined,
  ): void {
    this.streams.setSessionAudioFormat(sessionId, format);
  }

  /** Emit buffered short finals (one per turn) before the next question goes out. */
  flushCoalescedTranscript(sessionId: string, userId: string): void {
    for (const f of this.state.flushCoalesced(sessionId))
      this.events.transcript(userId, f.text, true, f.questionId, f.turnId);
  }

  clearSession(sessionId: string): void {
    this.cancelDisconnectCleanup(sessionId);
    this.state.controllers.get(sessionId)?.dispose();
    this.state.forgetSession(sessionId);
    this.streams.endStream(sessionId);
    this.streams.setSessionAudioFormat(sessionId, undefined);
  }

  private cancelDisconnectCleanup(sessionId: string): void {
    const timer = this.state.disconnectCleanupTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.state.disconnectCleanupTimers.delete(sessionId);
  }
}
