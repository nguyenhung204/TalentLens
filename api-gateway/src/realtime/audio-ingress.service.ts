import { Injectable, Logger } from '@nestjs/common';
import { AudioFlowController, FlowState } from './audio-flow-controller';
import {
  AudioStreamCallbacks,
  AudioStreamManager,
} from './audio-stream-manager';
import {
  clearAssembledEmitsForSession,
  shouldEmitAudioAssembled,
} from './audio-assembled-dedupe';
import {
  evaluateTranscriptFinal,
  getStableConversationalContext,
  type ConversationalContext,
  type ProvisionalTranscriptEvidence,
  rememberProvisionalTranscript,
} from './transcript-final-gate';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from './domain/listening-question';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { SessionActivityTracker } from './session-activity-tracker';
import type { AudioUplinkFormat } from './audio-stream-metadata';

const configuredDisconnectGraceMs = Number(
  process.env.REALTIME_DISCONNECT_GRACE_MS,
);
const DISCONNECT_GRACE_MS =
  Number.isFinite(configuredDisconnectGraceMs) &&
  configuredDisconnectGraceMs >= 1_000
    ? Math.floor(configuredDisconnectGraceMs)
    : 15_000;

/** Owns per-session live-STT state; Socket.IO transport is intentionally absent. */
@Injectable()
export class AudioIngressService {
  private readonly logger = new Logger(AudioIngressService.name);
  private readonly controllers = new Map<string, AudioFlowController>();
  private readonly listeningQuestionBySession = new Map<string, string>();
  private readonly listeningTurnBySession = new Map<string, string>();
  // A partial can aid a cautious conversational repair, but it must never be
  // merged into (and promoted as) a submitted final answer.
  private readonly finalCoalesceBySession = new Map<string, string>();
  private readonly provisionalEvidenceBySession = new Map<
    string,
    ProvisionalTranscriptEvidence
  >();
  private readonly assembledEmits = new Map<string, number>();
  private readonly userBySession = new Map<string, string>();
  private readonly partialCountBySession = new Map<string, number>();
  private readonly disconnectCleanupTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(
    private readonly streams: AudioStreamManager,
    private readonly events: RealtimeEventEmitter,
    // Optional so specs can build the service without the tracker.
    private readonly activity?: SessionActivityTracker,
  ) {}

  handleChunk(
    sessionId: string,
    userId: string,
    chunk: Buffer,
    languagePreference?: string,
    sttHotwords?: string[],
  ): void {
    this.cancelDisconnectCleanup(sessionId);
    this.getOrCreateController(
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
    const effectiveTurnId = turnId || `${sessionId}:legacy:${questionId}`;
    if (this.listeningTurnBySession.get(sessionId) === effectiveTurnId) return;
    // A provisional fragment belongs only to its current main question.
    this.clearTurnBoundState(sessionId);
    this.listeningQuestionBySession.set(sessionId, questionId);
    this.listeningTurnBySession.set(sessionId, effectiveTurnId);
    this.userBySession.set(sessionId, userId);
    const callbacks = this.createCallbacks(sessionId, userId, effectiveTurnId);
    if (turnId) {
      this.streams.rotateListeningStream(
        sessionId,
        questionId,
        callbacks,
        languagePreference,
        sttHotwords,
        effectiveTurnId,
      );
    } else {
      this.streams.rotateListeningStream(
        sessionId,
        questionId,
        callbacks,
        languagePreference,
        sttHotwords,
      );
    }
    this.getOrCreateController(
      sessionId,
      userId,
      languagePreference,
      sttHotwords,
    );
  }

  handleFlowControl(sessionId: string, signal: FlowState): void {
    const controller = this.controllers.get(sessionId);
    if (!controller) return;
    controller.handleFlowSignal(signal);
    const userId = this.userBySession.get(sessionId);
    if (userId)
      this.events.streamStatus(
        userId,
        signal === FlowState.WAIT ? 'buffering' : 'connected',
      );
  }

  pauseInactivity(sessionId: string): void {
    this.controllers.get(sessionId)?.pauseInactivityDetection();
  }

  resumeInactivity(sessionId: string): void {
    this.controllers.get(sessionId)?.resumeInactivityDetection();
  }

  getFlowController(sessionId: string): AudioFlowController | undefined {
    return this.controllers.get(sessionId);
  }

  getStableConversationalContext(
    sessionId: string,
    turnId = this.listeningTurnBySession.get(sessionId) ?? '',
    clear = false,
  ): ConversationalContext | null {
    return getStableConversationalContext(
      this.turnKey(sessionId, turnId),
      this.provisionalEvidenceBySession,
      clear,
    );
  }

  /** A rejected final remains unverified; never flush it after no_answer. */
  discardUnacceptedFinals(
    sessionId: string,
    turnId = this.listeningTurnBySession.get(sessionId) ?? '',
  ): void {
    this.finalCoalesceBySession.delete(this.turnKey(sessionId, turnId));
  }

  /**
   * Preserve a same-instance reconnect window, then release every local map.
   * This is transport cleanup only: Temporal remains the business authority.
   */
  deferSessionCleanup(sessionId: string): void {
    if (this.disconnectCleanupTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.disconnectCleanupTimers.delete(sessionId);
      this.logger.log(
        `[turn] realtime_cleanup session=${sessionId} reason=disconnect_grace_expired`,
      );
      this.clearSession(sessionId);
    }, DISCONNECT_GRACE_MS);
    timer.unref?.();
    this.disconnectCleanupTimers.set(sessionId, timer);
  }

  resumeSession(sessionId: string): void {
    this.cancelDisconnectCleanup(sessionId);
  }

  /**
   * Declared mic container from session:join (contract P1); every new
   * StreamAudio call for the session carries it as x-audio-format.
   */
  setAudioFormat(
    sessionId: string,
    format: AudioUplinkFormat | undefined,
  ): void {
    this.streams.setSessionAudioFormat(sessionId, format);
  }

  /**
   * Emit any short final still held in the coalesce buffer before the next
   * question goes out. The buffer is keyed per turn (`sessionId:turnId`), so
   * each buffered turn is flushed with its own turnId; clients drop it as a
   * stale turn if they have already moved on.
   */
  flushCoalescedTranscript(sessionId: string, userId: string): void {
    const prefix = `${sessionId}:`;
    const activeTurnId = this.listeningTurnBySession.get(sessionId);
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
      this.events.transcript(
        userId,
        text,
        true,
        questionId,
        turnId || undefined,
      );
    }
  }

  clearSession(sessionId: string): void {
    this.cancelDisconnectCleanup(sessionId);
    this.controllers.get(sessionId)?.dispose();
    this.controllers.delete(sessionId);
    this.listeningQuestionBySession.delete(sessionId);
    this.listeningTurnBySession.delete(sessionId);
    this.clearTurnBoundState(sessionId);
    this.userBySession.delete(sessionId);
    this.streams.endStream(sessionId);
    this.streams.setSessionAudioFormat(sessionId, undefined);
    clearAssembledEmitsForSession(this.assembledEmits, sessionId);
  }

  private cancelDisconnectCleanup(sessionId: string): void {
    const timer = this.disconnectCleanupTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.disconnectCleanupTimers.delete(sessionId);
  }

  private getOrCreateController(
    sessionId: string,
    userId: string,
    languagePreference?: string,
    sttHotwords?: string[],
  ): AudioFlowController {
    this.userBySession.set(sessionId, userId);
    let controller = this.controllers.get(sessionId);
    if (controller) return controller;
    controller = new AudioFlowController(sessionId, {
      onForward: (chunk) => {
        const activeTurnId = this.listeningTurnBySession.get(sessionId) ?? '';
        const activeUserId = this.userBySession.get(sessionId) ?? userId;
        const args: [
          string,
          Buffer,
          AudioStreamCallbacks,
          boolean,
          string | undefined,
          string[] | undefined,
          string | undefined,
          string?,
        ] = [
          sessionId,
          chunk,
          this.createCallbacks(sessionId, activeUserId, activeTurnId),
          false,
          languagePreference,
          sttHotwords,
          this.listeningQuestionBySession.get(sessionId),
        ];
        if (activeTurnId) args.push(activeTurnId);
        this.streams.sendAudioChunk(...args);
      },
      onDataLoss: (dropped) => this.events.dataLoss(userId, dropped),
      // Audio silence is not proof the Socket.IO connection is dead. Keep the
      // stream usable and ask the room UI to verify microphone capture.
      onInactivityDisconnect: () =>
        this.events.streamStatus(userId, 'checking_microphone'),
      onActivityResume: () => this.events.streamStatus(userId, 'connected'),
    });
    controller.startInactivityDetection();
    this.controllers.set(sessionId, controller);
    return controller;
  }

  private createCallbacks(
    sessionId: string,
    userId: string,
    turnId: string,
  ): AudioStreamCallbacks {
    return {
      onTranscriptPartial: (text) => {
        if (turnId && this.listeningTurnBySession.get(sessionId) !== turnId)
          return;
        const key = this.turnKey(sessionId, turnId);
        const partialCount = (this.partialCountBySession.get(key) ?? 0) + 1;
        this.partialCountBySession.set(key, partialCount);
        rememberProvisionalTranscript(
          key,
          text,
          this.provisionalEvidenceBySession,
        );
        this.logger.debug(
          `[turn] stt_partial session=${sessionId} question=${this.listeningQuestionBySession.get(sessionId) ?? ''} turn=${turnId} count=${partialCount} chars=${text.trim().length}`,
        );
        // Speech is input: it restarts the 3-minute idle rule.
        this.activity?.touchInput(sessionId);
        this.events.transcript(
          userId,
          text,
          false,
          this.listeningQuestionBySession.get(sessionId),
          turnId,
        );
      },
      onTranscriptFinal: (text) => {
        if (turnId && this.listeningTurnBySession.get(sessionId) !== turnId)
          return;
        const key = this.turnKey(sessionId, turnId);
        const evaluated = evaluateTranscriptFinal(
          key,
          text,
          this.finalCoalesceBySession,
          this.logger,
        );
        this.logger.log(
          `[turn] stt_final session=${sessionId} question=${this.listeningQuestionBySession.get(sessionId) ?? ''} turn=${turnId} accepted=${evaluated.shouldSubmit} reason=${evaluated.reason ?? 'accepted'} chars=${text.trim().length}`,
        );
        if (evaluated.shouldSubmit) {
          this.activity?.touchInput(sessionId);
          this.events.transcript(
            userId,
            evaluated.cleanText,
            true,
            this.listeningQuestionBySession.get(sessionId),
            turnId,
          );
        }
      },
      onFlowControl: (signal) => this.handleFlowControl(sessionId, signal),
      onAudioAssembled: (assembledSessionId, questionId, minioPath) => {
        const effectiveSessionId = assembledSessionId || sessionId;
        if (
          !shouldEmitAudioAssembled(
            this.assembledEmits,
            effectiveSessionId,
            questionId,
            minioPath,
          )
        )
          return;
        this.events.audioAssembled(userId, effectiveSessionId, minioPath);
      },
      onTTSAudio: (audio) => this.events.audioResponse(userId, audio),
      onError: (error) => {
        this.logger.error(
          `gRPC stream error for session ${sessionId}: ${error.message}`,
        );
        this.events.streamStatus(userId, 'disconnected');
      },
      onEnd: () => undefined,
    };
  }

  private turnKey(sessionId: string, turnId: string): string {
    return `${sessionId}:${turnId}`;
  }

  private clearTurnBoundState(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of this.finalCoalesceBySession.keys())
      if (key.startsWith(prefix)) this.finalCoalesceBySession.delete(key);
    for (const key of this.provisionalEvidenceBySession.keys())
      if (key.startsWith(prefix)) this.provisionalEvidenceBySession.delete(key);
    for (const key of this.partialCountBySession.keys())
      if (key.startsWith(prefix)) this.partialCountBySession.delete(key);
  }
}
