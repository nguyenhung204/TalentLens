import { Injectable, Logger } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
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
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from './listening-question';
import { runDetached } from '../common/async-utils';

/** Session states in which a no_answer signal must not advance the workflow. */
const NO_ANSWER_IGNORED_STATUSES = new Set([
  'paused',
  'forfeited',
  'completed',
  'awaiting_media',
  'evaluating',
  'system_failed',
]);

/** Interview room business lifecycle. Deliberately independent of Gateway decorators. */
@Injectable()
export class InterviewRealtimeLifecycleService {
  private readonly logger = new Logger(InterviewRealtimeLifecycleService.name);
  private readonly suspended = new Set<string>();
  private readonly noAnswerTurnIds = new Set<string>();
  private readonly concluding = new SessionConcludingCoordinator();

  constructor(
    private readonly sessions: SessionQueryService,
    private readonly grpc: GrpcClientService,
    private readonly pending: PendingQuestionStore,
    private readonly audioIngress: AudioIngressService,
    private readonly streams: AudioStreamManager,
    private readonly tts: TtsPlaybackService,
    private readonly events: RealtimeEventEmitter,
  ) {}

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
    if (payload?.sessionId) {
      this.suspended.delete(payload.sessionId);
      this.replayPending(userId, payload.sessionId);
    }
    this.events.resumed(userId, payload);
  }

  async handleJoined(
    client: Socket,
    data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = data?.sessionId ?? client.data?.sessionId;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId) throw new WsException('Session ID required');
    const session = await this.owned(sessionId, userId);
    if (session.status === 'system_failed') {
      client.emit('session:terminated', { sessionId, reason: 'system' });
      return { acknowledged: false, error: 'system_failed' };
    }
    if (
      ['completed', 'awaiting_media', 'evaluating'].includes(session.status)
    ) {
      client.emit('session:complete', { sessionId });
      return { acknowledged: false, error: 'session_complete' };
    }
    if (['forfeited', 'paused'].includes(session.status)) {
      return { acknowledged: false, error: `session_${session.status}` };
    }
    try {
      await this.grpc.callNotifyCandidateEvent({
        sessionId,
        eventType: 'joined',
      });
    } catch (error) {
      return this.joinFailure(client, sessionId, error);
    }
    const pending = await this.pending.get(sessionId);
    if (pending) this.replayPending(userId, sessionId, pending);
    return { acknowledged: true };
  }

  async handleReady(
    client: Socket,
    data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    const sessionId =
      (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!sessionId) throw new WsException('Session ID required');
    await this.assertOwner(client, sessionId);
    this.streams.cancelTTS(sessionId);
    try {
      await this.grpc.callNotifyCandidateEvent({
        sessionId,
        eventType: 'ready',
      });
      return { acknowledged: true };
    } catch (error) {
      this.logger.error(
        `Failed to notify ready ${sessionId}: ${String(error)}`,
      );
      return { acknowledged: false, error: 'workflow_unavailable' };
    }
  }

  async acknowledgeQuestion(
    client: Socket,
    turnId?: string,
  ): Promise<{ acknowledged: boolean }> {
    const sessionId = client.data?.sessionId as string | undefined;
    if (!sessionId || !turnId?.trim())
      throw new WsException('Session ID and turn ID required');
    await this.assertOwner(client, sessionId);
    await this.pending.acknowledge(sessionId, turnId.trim());
    return { acknowledged: true };
  }

  async handleNoAnswer(
    client: Socket,
    data: { questionId?: string; turnId?: string; questionIndex?: number },
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = client.data?.sessionId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId)
      throw new WsException('Must join a session before signaling no_answer');
    if (!data?.questionId || !data?.turnId)
      throw new WsException('questionId and turnId required');
    const turnId = data.turnId.trim();
    const questionId = toMainListeningQuestionId(data.questionId);
    if (!turnId || !questionId)
      throw new WsException('questionId and turnId required');
    const noAnswerKey = `${sessionId}:${turnId}`;
    if (this.noAnswerTurnIds.has(noAnswerKey)) return;
    let session: { status: string };
    try {
      session = await this.owned(sessionId, userId);
    } catch (error) {
      if (error instanceof WsException) throw error;
      this.logger.warn(
        `no_answer session lookup failed session=${sessionId}: ${String(error)}`,
      );
      return;
    }
    if (NO_ANSWER_IGNORED_STATUSES.has(session.status)) return;
    // Only a turn the workflow actually issued to this session may be
    // dismissed; arbitrary ids would grow the dedupe set without bound.
    if (!(await this.isIssuedTurn(sessionId, turnId))) {
      this.logger.warn(
        `Ignoring no_answer for unknown turn session=${sessionId} turn=${turnId}`,
      );
      return;
    }
    // Re-check after the awaits: a concurrent duplicate may have claimed it.
    if (this.noAnswerTurnIds.has(noAnswerKey)) return;
    this.noAnswerTurnIds.add(noAnswerKey);
    try {
      const conversationalContext =
        this.audioIngress.getStableConversationalContext(
          sessionId,
          turnId,
          true,
        );
      this.audioIngress.discardUnacceptedFinals(sessionId, turnId);
      this.logger.log(
        `[turn] no_answer session=${sessionId} turn=${turnId} mainQuestion=${questionId} fallback=${Boolean(conversationalContext)} source=${conversationalContext?.source ?? 'none'} confidence=${conversationalContext?.confidence ?? 0}`,
      );
      await this.grpc.callSubmitAnswer({
        sessionId,
        questionId,
        turnId,
        answerText: '',
        answerAudioPath: '',
        answerDurationMs: 0,
        conversationalContext: conversationalContext?.text ?? '',
        contextSource: conversationalContext?.source ?? '',
        contextConfidence: conversationalContext?.confidence ?? 0,
        submissionId: `no-answer:${turnId}`,
      });
    } catch (error) {
      // Release the claim so the client's retry is not swallowed as a dupe.
      this.noAnswerTurnIds.delete(noAnswerKey);
      this.logger.warn(
        `Failed no_answer session=${sessionId}: ${String(error)}`,
      );
    }
  }

  /** The turn is the live pending one or was delivered to this session. */
  private async isIssuedTurn(
    sessionId: string,
    turnId: string,
  ): Promise<boolean> {
    if (this.pending.peek(sessionId)?.turnId === turnId) return true;
    try {
      if ((await this.pending.get(sessionId))?.turnId === turnId) return true;
      return Boolean(await this.pending.getDelivered(sessionId, turnId));
    } catch (error) {
      this.logger.warn(
        `Turn lookup failed session=${sessionId} turn=${turnId}: ${String(error)}`,
      );
      return false;
    }
  }

  async handlePlaybackFinished(
    client: Socket,
    data: { sessionId?: string; questionId?: string; turnId?: string },
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const sessionId =
      (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!userId || !sessionId) return;
    try {
      await this.assertOwner(client, sessionId);
    } catch {
      return;
    }
    if (this.concluding.isActive(sessionId)) {
      // Mic is locked while concluding: never re-open listening here, only
      // complete the handshake when the closing turn itself finished playing.
      const playedQuestionId =
        typeof data?.questionId === 'string' ? data.questionId.trim() : '';
      this.concluding.finalizeHandshake(
        sessionId,
        playedQuestionId,
        this.concludingHooks(),
      );
      return;
    }
    const pending = this.pending.peek(sessionId);
    const questionId = pending?.questionId || data?.questionId || '';
    const turnId = pending?.turnId || data?.turnId || '';
    if (!questionId || !turnId || isNonAnswerListeningId(questionId)) return;
    this.audioIngress.rotateListening(
      sessionId,
      userId,
      questionId,
      client.data?.languagePreference as string | undefined,
      client.data?.sttHotwords as string[] | undefined,
      turnId,
    );
  }

  async cacheQuestion(
    sessionId: string,
    entry: {
      questionText: string;
      questionId: string;
      turnId: string;
      topic?: string;
      voiceId: string;
    },
  ): Promise<'created' | 'pending_same' | 'delivered'> {
    const result = await this.pending.cache(sessionId, entry);
    if (result === 'created') {
      const session = await this.sessions
        .getSession(sessionId)
        .catch(() => null);
      if (session?.user_id)
        this.audioIngress.flushCoalescedTranscript(sessionId, session.user_id);
    }
    return result;
  }

  replayPending(
    userId: string,
    sessionId: string,
    supplied?: PendingQuestion,
  ): void {
    if (this.suspended.has(sessionId)) return;
    const pending = supplied ?? this.pending.peek(sessionId);
    if (!pending?.questionText || !pending.questionId) return;
    if (this.isClosing(pending)) {
      this.beginConcluding(
        userId,
        sessionId,
        pending.questionText,
        this.estimateTtl(pending.questionText),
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

  async replayDelivered(
    userId: string,
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    if (this.suspended.has(sessionId)) return;
    const delivered = await this.pending.getDelivered(sessionId, turnId);
    if (delivered) this.replayPending(userId, sessionId, delivered);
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
    for (const key of this.noAnswerTurnIds)
      if (key.startsWith(`${sessionId}:`)) this.noAnswerTurnIds.delete(key);
    this.concluding.clear(sessionId);
    this.audioIngress.clearSession(sessionId);
    runDetached(this.logger, `Pending submission clear ${sessionId}`, () =>
      Promise.resolve(this.pending.clear(sessionId)),
    );
  }

  private async owned(sessionId: string, userId: string): Promise<any> {
    const session = await this.sessions.getSession(sessionId);
    if (!session || session.user_id !== userId)
      throw new WsException('Forbidden');
    return session;
  }

  private async assertOwner(client: Socket, sessionId: string): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    const joined = client.data?.sessionId as string | undefined;
    if (joined && joined !== sessionId) throw new WsException('Forbidden');
    await this.owned(sessionId, userId);
  }

  private async joinFailure(
    client: Socket,
    sessionId: string,
    error: unknown,
  ): Promise<{ acknowledged: boolean; error: string }> {
    const message = error instanceof Error ? error.message : String(error);
    if (/already completed|not found/i.test(message)) {
      const latest = await this.sessions
        .getSession(sessionId)
        .catch(() => null);
      if (latest?.status === 'system_failed') {
        client.emit('session:terminated', { sessionId, reason: 'system' });
        return { acknowledged: false, error: 'system_failed' };
      }
      if (
        latest &&
        ['completed', 'awaiting_media', 'evaluating'].includes(latest.status)
      ) {
        client.emit('session:complete', { sessionId });
        return { acknowledged: false, error: 'session_complete' };
      }
      client.emit('session:terminated', { sessionId, reason: 'system' });
      return { acknowledged: false, error: 'workflow_not_found' };
    }
    client.emit('session:terminated', { sessionId, reason: 'system' });
    return { acknowledged: false, error: 'workflow_unavailable' };
  }

  private isClosing(pending: PendingQuestion): boolean {
    return (
      (pending.topic ?? '').toLowerCase() === 'closing' ||
      toMainListeningQuestionId(pending.questionId)
        .toLowerCase()
        .endsWith('-closing')
    );
  }

  private estimateTtl(text: string): number {
    return (
      Math.max(2500, text.split(/\s+/).filter(Boolean).length * 420) + 3000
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
        for (const key of this.noAnswerTurnIds)
          if (key.startsWith(`${sessionId}:`)) this.noAnswerTurnIds.delete(key);
        this.audioIngress.clearSession(sessionId);
        this.events.terminated(userId, { sessionId, reason });
      },
    };
  }
}
