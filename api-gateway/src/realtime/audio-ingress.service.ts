import { Injectable, Logger } from '@nestjs/common';
import { AudioFlowController, FlowState } from './audio-flow-controller';
import { AudioStreamCallbacks, AudioStreamManager } from './audio-stream-manager';
import {
  clearAssembledEmitsForSession,
  shouldEmitAudioAssembled,
} from './audio-assembled-dedupe';
import { evaluateTranscriptFinal } from './transcript-final-gate';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from './listening-question';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';

/** Owns per-session live-STT state; Socket.IO transport is intentionally absent. */
@Injectable()
export class AudioIngressService {
  private readonly logger = new Logger(AudioIngressService.name);
  private readonly controllers = new Map<string, AudioFlowController>();
  private readonly listeningQuestionBySession = new Map<string, string>();
  private readonly transcriptCoalesceBySession = new Map<string, string>();
  private readonly assembledEmits = new Map<string, number>();
  private readonly userBySession = new Map<string, string>();

  constructor(
    private readonly streams: AudioStreamManager,
    private readonly events: RealtimeEventEmitter,
  ) {}

  handleChunk(
    sessionId: string,
    userId: string,
    chunk: Buffer,
    languagePreference?: string,
    sttHotwords?: string[],
  ): void {
    this.getOrCreateController(sessionId, userId, languagePreference, sttHotwords)
      .handleChunk(chunk);
  }

  rotateListening(
    sessionId: string,
    userId: string,
    rawQuestionId: string,
    languagePreference?: string,
    sttHotwords?: string[],
  ): void {
    const questionId = toMainListeningQuestionId(rawQuestionId);
    if (!questionId || isNonAnswerListeningId(questionId)) return;
    if (this.listeningQuestionBySession.get(sessionId) === questionId) return;
    this.listeningQuestionBySession.set(sessionId, questionId);
    this.userBySession.set(sessionId, userId);
    const callbacks = this.createCallbacks(sessionId, userId);
    this.streams.rotateListeningStream(
      sessionId,
      questionId,
      callbacks,
      languagePreference,
      sttHotwords,
    );
    this.getOrCreateController(sessionId, userId, languagePreference, sttHotwords);
  }

  handleFlowControl(sessionId: string, signal: FlowState): void {
    const controller = this.controllers.get(sessionId);
    if (!controller) return;
    controller.handleFlowSignal(signal);
    const userId = this.userBySession.get(sessionId);
    if (userId) this.events.streamStatus(userId, signal === FlowState.WAIT ? 'buffering' : 'connected');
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

  getCoalescedTranscript(sessionId: string, clear = false): string {
    const text = this.transcriptCoalesceBySession.get(sessionId)?.trim() ?? '';
    if (clear) this.transcriptCoalesceBySession.delete(sessionId);
    return text;
  }

  flushCoalescedTranscript(sessionId: string, userId: string): void {
    const text = this.getCoalescedTranscript(sessionId, true);
    if (text) this.events.transcript(userId, text, true);
  }

  clearSession(sessionId: string): void {
    this.controllers.get(sessionId)?.dispose();
    this.controllers.delete(sessionId);
    this.listeningQuestionBySession.delete(sessionId);
    this.transcriptCoalesceBySession.delete(sessionId);
    this.userBySession.delete(sessionId);
    this.streams.endStream(sessionId);
    clearAssembledEmitsForSession(this.assembledEmits, sessionId);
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
    const callbacks = this.createCallbacks(sessionId, userId);
    controller = new AudioFlowController(sessionId, {
      onForward: (chunk) => this.streams.sendAudioChunk(
        sessionId,
        chunk,
        callbacks,
        false,
        languagePreference,
        sttHotwords,
        this.listeningQuestionBySession.get(sessionId),
      ),
      onDataLoss: (dropped) => this.events.dataLoss(userId, dropped),
      onInactivityDisconnect: () => this.events.streamStatus(userId, 'disconnected'),
      onActivityResume: () => this.events.streamStatus(userId, 'connected'),
    });
    controller.startInactivityDetection();
    this.controllers.set(sessionId, controller);
    return controller;
  }

  private createCallbacks(sessionId: string, userId: string): AudioStreamCallbacks {
    return {
      onTranscriptPartial: (text) => this.events.transcript(userId, text, false),
      onTranscriptFinal: (text) => {
        const evaluated = evaluateTranscriptFinal(
          sessionId,
          text,
          this.transcriptCoalesceBySession,
          this.logger,
        );
        if (evaluated.shouldSubmit) this.events.transcript(userId, evaluated.cleanText, true);
      },
      onFlowControl: (signal) => this.handleFlowControl(sessionId, signal),
      onAudioAssembled: (assembledSessionId, questionId, minioPath) => {
        const effectiveSessionId = assembledSessionId || sessionId;
        if (!shouldEmitAudioAssembled(this.assembledEmits, effectiveSessionId, questionId, minioPath)) return;
        this.events.audioAssembled(userId, effectiveSessionId, minioPath);
      },
      onTTSAudio: (audio) => this.events.audioResponse(userId, audio),
      onError: (error) => {
        this.logger.error(`gRPC stream error for session ${sessionId}: ${error.message}`);
        this.events.streamStatus(userId, 'disconnected');
      },
      onEnd: () => undefined,
    };
  }
}
