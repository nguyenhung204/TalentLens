import { Injectable, Logger } from '@nestjs/common';
import { Socket } from 'socket.io';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { SessionQueryService } from '../interviews/session-query.service';
import {
  PendingQuestionStore,
  PendingQuestion,
} from './pending-question.store';
import { AudioIngressService } from './audio-ingress.service';
import { AudioStreamManager } from './audio-stream-manager';
import { SessionConcludingCoordinator } from './session-concluding.coordinator';
import { TtsPlaybackService } from './tts-playback.service';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { estimateClosingTtlMs, isClosingQuestion } from './domain/closing-turn';
import { AcknowledgeQuestion } from './application/acknowledge-question';
import {
  CacheQuestion,
  type CacheQuestionEntry,
} from './application/cache-question';
import { HandleJoined } from './application/handle-joined';
import {
  HandleNoAnswer,
  NoAnswerRegistry,
} from './application/handle-no-answer';
import { HandlePlaybackFinished } from './application/handle-playback-finished';
import { HandleReady } from './application/handle-ready';
import { ReplayDelivered } from './application/replay-delivered';
import { SessionOwnership } from './application/session-ownership';
import { runDetached } from '../common/async-utils';

/** Interview room business lifecycle. Deliberately independent of Gateway decorators. */
@Injectable()
export class InterviewRealtimeLifecycleService {
  private readonly logger = new Logger(InterviewRealtimeLifecycleService.name);
  private readonly suspended = new Set<string>();
  private readonly noAnswerTurns = new NoAnswerRegistry();
  private readonly concluding = new SessionConcludingCoordinator();
  private readonly joinedUseCase: HandleJoined;
  private readonly readyUseCase: HandleReady;
  private readonly acknowledgeUseCase: AcknowledgeQuestion;
  private readonly noAnswerUseCase: HandleNoAnswer;
  private readonly playbackFinishedUseCase: HandlePlaybackFinished;
  private readonly cacheUseCase: CacheQuestion;
  private readonly replayDeliveredUseCase: ReplayDelivered;

  constructor(
    private readonly sessions: SessionQueryService,
    private readonly grpc: GrpcClientService,
    private readonly pending: PendingQuestionStore,
    private readonly audioIngress: AudioIngressService,
    private readonly streams: AudioStreamManager,
    private readonly tts: TtsPlaybackService,
    private readonly events: RealtimeEventEmitter,
  ) {
    const ownership = new SessionOwnership(sessions);
    const replay = (userId: string, sessionId: string, p: PendingQuestion) =>
      this.replayPending(userId, sessionId, p);
    this.joinedUseCase = new HandleJoined(
      ownership,
      sessions,
      grpc,
      pending,
      replay,
    );
    this.readyUseCase = new HandleReady(
      ownership,
      grpc,
      (sessionId) => this.streams.cancelTTS(sessionId),
      this.logger,
    );
    this.acknowledgeUseCase = new AcknowledgeQuestion(ownership, pending);
    this.noAnswerUseCase = new HandleNoAnswer(
      ownership,
      grpc,
      pending,
      audioIngress,
      this.noAnswerTurns,
      this.logger,
    );
    this.playbackFinishedUseCase = new HandlePlaybackFinished(
      ownership,
      pending,
      this.concluding,
      (sessionId, playedQuestionId) =>
        this.concluding.finalizeHandshake(
          sessionId,
          playedQuestionId,
          this.concludingHooks(),
        ),
      (...args) => this.audioIngress.rotateListening(...args),
    );
    this.cacheUseCase = new CacheQuestion(
      pending,
      sessions,
      (sessionId, userId) =>
        this.audioIngress.flushCoalescedTranscript(sessionId, userId),
    );
    this.replayDeliveredUseCase = new ReplayDelivered(
      pending,
      (sessionId) => this.suspended.has(sessionId),
      replay,
    );
  }

  ensureTtsSuspended(sessionId: string): void {
    this.suspended.add(sessionId);
    this.streams.cancelTTS(sessionId);
  }

  isTtsSuspended(sessionId: string): boolean {
    return this.suspended.has(sessionId);
  }

  sendInterrupted(userId: string, payload: any): void {
    if (payload?.sessionId) this.ensureTtsSuspended(payload.sessionId);
    this.events.interrupted(userId, payload);
  }

  sendResumed(userId: string, payload: any): void {
    const sessionId: string | undefined = payload?.sessionId;
    if (sessionId) {
      this.suspended.delete(sessionId);
      if (this.pending.peek(sessionId)) {
        this.replayPending(userId, sessionId);
      } else {
        // Paused after the question was acknowledged: nothing is pending, so
        // re-ask the question the candidate heard last instead of resuming
        // into silence.
        void this.replayLastDelivered(userId, sessionId);
      }
    }
    this.events.resumed(userId, payload);
  }

  private async replayLastDelivered(
    userId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      const delivered = await this.pending.getLastDelivered(sessionId);
      // A newer question may have been published while Redis answered.
      if (!delivered || this.pending.peek(sessionId)) return;
      this.replayPending(userId, sessionId, delivered);
    } catch (error) {
      this.logger.warn(
        `Could not replay last question on resume for ${sessionId}: ${String(error)}`,
      );
    }
  }

  handleJoined(
    client: Socket,
    data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    return this.joinedUseCase.execute(client, data);
  }

  handleReady(
    client: Socket,
    data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    return this.readyUseCase.execute(client, data);
  }

  acknowledgeQuestion(
    client: Socket,
    turnId?: string,
  ): Promise<{ acknowledged: boolean }> {
    return this.acknowledgeUseCase.execute(client, turnId);
  }

  handleNoAnswer(
    client: Socket,
    data: { questionId?: string; turnId?: string; questionIndex?: number },
  ): Promise<void> {
    return this.noAnswerUseCase.execute(client, data);
  }

  handlePlaybackFinished(
    client: Socket,
    data: { sessionId?: string; questionId?: string; turnId?: string },
  ): Promise<void> {
    return this.playbackFinishedUseCase.execute(client, data);
  }

  cacheQuestion(
    sessionId: string,
    entry: CacheQuestionEntry,
  ): Promise<'created' | 'pending_same' | 'delivered'> {
    return this.cacheUseCase.execute(sessionId, entry);
  }

  replayPending(
    userId: string,
    sessionId: string,
    supplied?: PendingQuestion,
  ): void {
    if (this.suspended.has(sessionId)) return;
    const pending = supplied ?? this.pending.peek(sessionId);
    if (!pending?.questionText || !pending.questionId) return;
    if (isClosingQuestion(pending)) {
      this.beginConcluding(
        userId,
        sessionId,
        pending.questionText,
        estimateClosingTtlMs(pending.questionText),
        pending.voiceId,
        pending.questionId,
      );
      return;
    }
    this.events.question(userId, {
      questionText: pending.questionText,
      questionId: pending.questionId,
      turnId: pending.turnId,
      topic: pending.topic,
    });
    this.requestTts(
      userId,
      sessionId,
      pending.questionText,
      pending.voiceId,
      pending.questionId,
      pending.turnId,
    );
  }

  replayDelivered(
    userId: string,
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    return this.replayDeliveredUseCase.execute(userId, sessionId, turnId);
  }

  requestTts(
    userId: string,
    sessionId: string,
    text: string,
    voiceId = 'default',
    questionId = '',
    turnId = '',
    extra?: { onStreamDelivered?: (audioMs: number) => void },
  ): void {
    this.tts.request(userId, sessionId, text, voiceId, questionId, {
      isSuspended: () => this.suspended.has(sessionId),
      pauseAudioIngress: () => this.audioIngress.pauseInactivity(sessionId),
      resumeAudioIngress: () => this.audioIngress.resumeInactivity(sessionId),
      sendAudio: (audio) => this.events.audioResponse(userId, audio),
      sendStreamState: (streamId, status) =>
        this.events.ttsStream(userId, {
          sessionId,
          streamId,
          status,
        }),
      sendStreamConnected: () => this.events.streamStatus(userId, 'connected'),
      onStreamDelivered: extra?.onStreamDelivered,
    });
  }

  beginConcluding(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId = 'en',
    questionId = '',
  ): void {
    this.concluding.begin(
      userId,
      sessionId,
      message,
      fallbackTtlMs,
      voiceId,
      this.concludingHooks(),
      questionId,
    );
  }

  complete(sessionId: string): void {
    this.suspended.delete(sessionId);
    this.noAnswerTurns.clearSession(sessionId);
    this.concluding.clear(sessionId);
    this.audioIngress.clearSession(sessionId);
    runDetached(this.logger, `Pending submission clear ${sessionId}`, () =>
      Promise.resolve(this.pending.clear(sessionId)),
    );
  }

  private concludingHooks() {
    return {
      sendSessionConcluding: (userId: string, payload: any) =>
        this.events.concluding(userId, payload),
      requestTTS: (
        userId: string,
        sessionId: string,
        text: string,
        voiceId: string,
        questionId?: string,
      ) => {
        this.requestTts(userId, sessionId, text, voiceId, questionId, '', {
          onStreamDelivered: (audioMs: number) => {
            this.concluding.armFallbackTimer(
              sessionId,
              audioMs,
              this.concludingHooks(),
            );
          },
        });
      },
      onFinalize: (
        userId: string,
        sessionId: string,
        reason: 'handshake' | 'timeout' | 'system',
      ) => {
        this.noAnswerTurns.clearSession(sessionId);
        this.audioIngress.clearSession(sessionId);
        this.events.terminated(userId, { sessionId, reason });
      },
    };
  }
}
