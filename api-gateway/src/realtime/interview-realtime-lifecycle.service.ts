import { Injectable, Logger } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { SessionQueryService } from '../interviews/session-query.service';
import { PendingQuestionStore, PendingQuestion } from './pending-question.store';
import { AudioIngressService } from './audio-ingress.service';
import { AudioStreamManager } from './audio-stream-manager';
import { SessionConcludingCoordinator } from './session-concluding.coordinator';
import { TtsPlaybackService } from './tts-playback.service';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { isNonAnswerListeningId, toMainListeningQuestionId } from './listening-question';

/** Interview room business lifecycle. Deliberately independent of Gateway decorators. */
@Injectable()
export class InterviewRealtimeLifecycleService {
  private readonly logger = new Logger(InterviewRealtimeLifecycleService.name);
  private readonly suspended = new Set<string>();
  private readonly noAnswerIndex = new Map<string, number>();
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

  async handleJoined(client: Socket, data: { sessionId?: string }): Promise<{ acknowledged: boolean; error?: string }> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = data?.sessionId ?? client.data?.sessionId;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId) throw new WsException('Session ID required');
    const session = await this.owned(sessionId, userId);
    if (session.status === 'system_failed') {
      client.emit('session:terminated', { sessionId, reason: 'system' });
      return { acknowledged: false, error: 'system_failed' };
    }
    if (['completed', 'awaiting_media', 'evaluating'].includes(session.status)) {
      client.emit('session:complete', { sessionId });
      return { acknowledged: false, error: 'session_complete' };
    }
    if (['forfeited', 'paused'].includes(session.status)) {
      return { acknowledged: false, error: `session_${session.status}` };
    }
    try {
      await this.grpc.callNotifyCandidateEvent({ sessionId, eventType: 'joined' });
    } catch (error) {
      return this.joinFailure(client, sessionId, error);
    }
    const pending = await this.pending.get(sessionId);
    if (pending) this.replayPending(userId, sessionId, pending);
    return { acknowledged: true };
  }

  async handleReady(client: Socket, data: { sessionId?: string }): Promise<{ acknowledged: boolean; error?: string }> {
    const sessionId = (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!sessionId) throw new WsException('Session ID required');
    await this.assertOwner(client, sessionId);
    this.streams.cancelTTS(sessionId);
    try {
      await this.grpc.callNotifyCandidateEvent({ sessionId, eventType: 'ready' });
      return { acknowledged: true };
    } catch (error) {
      this.logger.error(`Failed to notify ready ${sessionId}: ${String(error)}`);
      return { acknowledged: false, error: 'workflow_unavailable' };
    }
  }

  async acknowledgeQuestion(client: Socket, questionId?: string): Promise<{ acknowledged: boolean }> {
    const sessionId = client.data?.sessionId as string | undefined;
    if (!sessionId || !questionId?.trim()) throw new WsException('Session ID and question ID required');
    await this.assertOwner(client, sessionId);
    await this.pending.acknowledge(sessionId, questionId.trim());
    return { acknowledged: true };
  }

  async handleNoAnswer(client: Socket, data: { questionId?: string; questionIndex?: number }): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = client.data?.sessionId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    if (!sessionId) throw new WsException('Must join a session before signaling no_answer');
    if (!data?.questionId) throw new WsException('questionId required');
    const index = Number.isFinite(data.questionIndex) ? Number(data.questionIndex) : null;
    if (index != null && this.noAnswerIndex.get(sessionId) === index) return;
    if (index != null) this.noAnswerIndex.set(sessionId, index);
    try {
      const session = await this.owned(sessionId, userId);
      if (['paused', 'forfeited', 'completed', 'awaiting_media', 'evaluating', 'system_failed'].includes(session.status)) return;
      const answerText = this.audioIngress.getCoalescedTranscript(sessionId, true);
      const questionId = toMainListeningQuestionId(data.questionId);
      if (!questionId) throw new WsException('questionId required');
      await this.grpc.callSubmitAnswer({
        sessionId,
        questionId,
        answerText,
        answerAudioPath: '',
        answerDurationMs: 0,
        // A no-answer is also retried at-least-once by transport layers. Keep
        // its identity stable so Temporal treats replay as a no-op.
        submissionId: `no-answer:${questionId}:${index ?? ''}`,
      });
      if (answerText) this.events.transcript(userId, answerText, true);
    } catch (error) {
      if (error instanceof WsException) throw error;
      this.logger.warn(`Failed no_answer session=${sessionId}: ${String(error)}`);
    }
  }

  async handlePlaybackFinished(client: Socket, data: { sessionId?: string; questionId?: string }): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    const sessionId = (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!userId || !sessionId) return;
    try { await this.assertOwner(client, sessionId); } catch { return; }
    this.concluding.finalize(sessionId, 'handshake', this.concludingHooks());
    const pending = this.pending.peek(sessionId);
    const questionId = toMainListeningQuestionId(pending?.questionId || data?.questionId || '');
    if (!questionId || isNonAnswerListeningId(questionId)) return;
    this.audioIngress.rotateListening(
      sessionId, userId, questionId,
      client.data?.languagePreference as string | undefined,
      client.data?.sttHotwords as string[] | undefined,
    );
  }

  async cacheQuestion(sessionId: string, entry: { questionText: string; questionId: string; topic?: string; voiceId: string }): Promise<'created' | 'pending_same' | 'delivered'> {
    const result = await this.pending.cache(sessionId, entry);
    if (result === 'created') {
      const session = await this.sessions.getSession(sessionId).catch(() => null);
      if (session?.user_id) this.audioIngress.flushCoalescedTranscript(sessionId, session.user_id);
    }
    return result;
  }

  replayPending(userId: string, sessionId: string, supplied?: PendingQuestion): void {
    if (this.suspended.has(sessionId)) return;
    const pending = supplied ?? this.pending.peek(sessionId);
    if (!pending?.questionText || !pending.questionId) return;
    if (this.isClosing(pending)) {
      this.beginConcluding(userId, sessionId, pending.questionText, this.estimateTtl(pending.questionText), pending.voiceId, pending.questionId);
      return;
    }
    this.events.question(userId, { questionText: pending.questionText, questionId: pending.questionId, topic: pending.topic });
    this.requestTts(userId, sessionId, pending.questionText, pending.voiceId, pending.questionId);
  }

  requestTts(userId: string, sessionId: string, text: string, voiceId = 'default', questionId = ''): void {
    this.tts.request(userId, sessionId, text, voiceId, questionId, {
      isSuspended: () => this.suspended.has(sessionId),
      pauseAudioIngress: () => this.audioIngress.pauseInactivity(sessionId),
      resumeAudioIngress: () => this.audioIngress.resumeInactivity(sessionId),
      sendAudio: (audio) => this.events.audioResponse(userId, audio),
      sendStreamConnected: () => this.events.streamStatus(userId, 'connected'),
    });
  }

  beginConcluding(userId: string, sessionId: string, message: string, fallbackTtlMs: number, voiceId = 'en', questionId = ''): void {
    this.concluding.begin(userId, sessionId, message, fallbackTtlMs, voiceId, this.concludingHooks(), questionId);
  }

  complete(sessionId: string): void {
    this.suspended.delete(sessionId);
    this.noAnswerIndex.delete(sessionId);
    this.concluding.clear(sessionId);
    this.audioIngress.clearSession(sessionId);
    void this.pending.clear(sessionId);
  }

  private async owned(sessionId: string, userId: string): Promise<any> {
    const session = await this.sessions.getSession(sessionId);
    if (!session || session.user_id !== userId) throw new WsException('Forbidden');
    return session;
  }

  private async assertOwner(client: Socket, sessionId: string): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    const joined = client.data?.sessionId as string | undefined;
    if (joined && joined !== sessionId) throw new WsException('Forbidden');
    await this.owned(sessionId, userId);
  }

  private async joinFailure(client: Socket, sessionId: string, error: unknown): Promise<{ acknowledged: boolean; error: string }> {
    const message = error instanceof Error ? error.message : String(error);
    if (/already completed|not found/i.test(message)) {
      const latest = await this.sessions.getSession(sessionId).catch(() => null);
      if (latest?.status === 'system_failed') {
        client.emit('session:terminated', { sessionId, reason: 'system' });
        return { acknowledged: false, error: 'system_failed' };
      }
      if (latest && ['completed', 'awaiting_media', 'evaluating'].includes(latest.status)) {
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
    return (pending.topic ?? '').toLowerCase() === 'closing' || toMainListeningQuestionId(pending.questionId).toLowerCase().endsWith('-closing');
  }

  private estimateTtl(text: string): number {
    return Math.max(2500, text.split(/\s+/).filter(Boolean).length * 420) + 3000;
  }

  private concludingHooks() {
    return {
      sendSessionConcluding: (userId: string, payload: any) => this.events.concluding(userId, payload),
      requestTTS: (userId: string, sessionId: string, text: string, voiceId: string, questionId?: string) => this.requestTts(userId, sessionId, text, voiceId, questionId),
      onFinalize: (userId: string, sessionId: string, reason: 'handshake' | 'timeout' | 'system') => {
        this.noAnswerIndex.delete(sessionId);
        this.audioIngress.clearSession(sessionId);
        this.events.terminated(userId, { sessionId, reason });
      },
    };
  }
}
