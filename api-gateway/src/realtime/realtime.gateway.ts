import { parseAudioUplinkFormat } from './audio-stream-metadata';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Namespace, Socket } from 'socket.io';
import { CREDENTIALED_CORS } from '../common/cors-origins';
import type {
  SessionRealtimeNotifier,
  WorkflowRealtimeNotifier,
} from '../interviews/session-realtime.notifier';
import {
  SessionConcludingPayload,
  SessionEvaluationPayload,
  SessionInterruptedPayload,
  SessionResumedPayload,
  SessionTerminatedPayload,
} from './interfaces';
import { FlowState } from './audio-flow-controller';
import { AudioIngressService } from './audio-ingress.service';
import { InterviewRoomService } from './interview-room.service';
import { InterviewRealtimeLifecycleService } from './interview-realtime-lifecycle.service';
import { RealtimeConnectionService } from './realtime-connection.service';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { TtsPlaybackService } from './tts-playback.service';
import { SessionActivityTracker } from './session-activity-tracker';

function positiveEnvInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/** Largest single audio:chunk accepted (bytes). */
export const MAX_AUDIO_CHUNK_BYTES = positiveEnvInt(
  'REALTIME_AUDIO_MAX_CHUNK_BYTES',
  256 * 1024,
);
/** Max audio:chunk messages per socket per second (clients send ~4-10/s). */
export const MAX_AUDIO_CHUNKS_PER_SECOND = positiveEnvInt(
  'REALTIME_AUDIO_MAX_CHUNKS_PER_SECOND',
  50,
);

interface AudioRateWindow {
  windowStart: number;
  count: number;
  dropped: number;
}

/**
 * Socket.IO transport adapter. Business state and external side effects live
 * in connection, room, lifecycle, audio-ingress, TTS and event-emitter services.
 */
@WebSocketGateway({ cors: CREDENTIALED_CORS, namespace: '/interview' })
export class RealtimeGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    SessionRealtimeNotifier,
    WorkflowRealtimeNotifier
{
  /** Namespaced gateway: Nest injects the '/interview' Namespace, not the root Server. */
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly connections: RealtimeConnectionService,
    private readonly rooms: InterviewRoomService,
    private readonly lifecycle: InterviewRealtimeLifecycleService,
    private readonly audioIngress: AudioIngressService,
    private readonly tts: TtsPlaybackService,
    private readonly events: RealtimeEventEmitter,
    private readonly activity: SessionActivityTracker,
  ) {}

  /** Handshake verdict (incl. async revocation) is settled before CONNECT. */
  afterInit(server?: Pick<Namespace, 'use'>): void {
    this.events.bind(this.server);
    server?.use?.((socket, next) => {
      void this.connections.resolveHandshake(socket).then(() => next());
    });
    this.logger.log('Realtime Gateway initialized');
  }

  handleConnection(client: Socket): void {
    this.connections.connect(client);
  }

  handleDisconnect(client: Socket): void {
    this.connections.disconnect(client);
    const sessionId = client.data?.sessionId as string | undefined;
    if (
      !sessionId ||
      this.events.countLocalSessionSockets(sessionId, client.id) > 0
    )
      return;
    this.activity.release(sessionId);
    // A reconnect may land after the old socket closes. Keep local audio state
    // briefly for a same-instance reconnect, but always release it afterwards.
    this.audioIngress.deferSessionCleanup(sessionId);
    this.tts.clearSession(sessionId);
  }

  @SubscribeMessage('audio:chunk')
  handleAudioChunk(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: Buffer,
  ): void {
    const userId = client.data?.userId as string | undefined;
    const sessionId = client.data?.sessionId as string | undefined;
    if (!userId) throw new WsException('Not authenticated');
    if (!Buffer.isBuffer(data) && !((data as unknown) instanceof ArrayBuffer)) {
      throw new WsException('Invalid audio data: expected binary');
    }
    if (!sessionId)
      throw new WsException('Must join a session before streaming audio');
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (chunk.length > MAX_AUDIO_CHUNK_BYTES) {
      throw new WsException(
        `Audio chunk too large (${chunk.length} > ${MAX_AUDIO_CHUNK_BYTES} bytes)`,
      );
    }
    if (!this.allowAudioChunk(client, sessionId)) return;
    this.activity.touch(sessionId);
    this.audioIngress.handleChunk(
      sessionId,
      userId,
      chunk,
      client.data?.languagePreference as string | undefined,
      client.data?.sttHotwords as string[] | undefined,
    );
  }

  /**
   * Fixed one-second window per socket. Excess chunks are dropped (not
   * errored) so a misbehaving client cannot flood the STT pipeline, and the
   * drop is logged once per window.
   */
  private allowAudioChunk(client: Socket, sessionId: string): boolean {
    const data = (client.data ??= {}) as { audioRate?: AudioRateWindow };
    const now = Date.now();
    let rate = data.audioRate;
    if (!rate || now - rate.windowStart >= 1_000) {
      if (rate?.dropped) {
        this.logger.warn(
          `audio:chunk rate limit dropped ${rate.dropped} chunk(s) session=${sessionId} socket=${client.id}`,
        );
      }
      rate = { windowStart: now, count: 0, dropped: 0 };
      data.audioRate = rate;
    }
    rate.count += 1;
    if (rate.count <= MAX_AUDIO_CHUNKS_PER_SECOND) return true;
    rate.dropped += 1;
    return false;
  }

  // Outbound adapter methods retained for existing consumers and domain ports.
  sendAudioResponse(userId: string, audio: Buffer): void {
    this.events.audioResponse(userId, audio);
  }

  sendTranscriptPartial(userId: string, text: string): void {
    this.events.transcript(userId, text, false);
  }

  sendTranscriptFinal(userId: string, text: string): void {
    this.events.transcript(userId, text, true);
  }

  sendSessionQuestion(
    userId: string,
    questionText: string,
    questionId: string,
    turnId: string,
    topic?: string,
  ): void {
    this.events.question(userId, { questionText, questionId, turnId, topic });
  }

  sendSessionEvaluation(userId: string, score: number, feedback: string): void {
    this.events.evaluation(userId, { score, feedback });
  }

  sendTurnProcessed(
    userId: string,
    payload: {
      sessionId: string;
      submissionId: string;
      turnId: string;
      status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed';
      appliedAction?: string;
    },
  ): void {
    this.events.turnProcessed(userId, payload);
  }

  sendStreamStatus(
    userId: string,
    status: 'connected' | 'buffering' | 'checking_microphone' | 'disconnected',
  ): void {
    this.events.streamStatus(userId, status);
  }

  sendStreamDataLoss(userId: string, droppedBytes: number): void {
    this.events.dataLoss(userId, droppedBytes);
  }

  ensureTtsSuspended(sessionId: string): void {
    this.lifecycle.ensureTtsSuspended(sessionId);
  }

  sendSessionInterrupted(
    userId: string,
    payload: SessionInterruptedPayload,
  ): void {
    this.lifecycle.sendInterrupted(userId, payload);
  }

  sendSessionResumed(userId: string, payload: SessionResumedPayload): void {
    this.lifecycle.sendResumed(userId, payload);
  }

  isTtsSuspended(sessionId: string): boolean {
    return this.lifecycle.isTtsSuspended(sessionId);
  }

  replayPendingQuestion(userId: string, sessionId: string): void {
    this.lifecycle.replayPending(userId, sessionId);
  }

  sendSessionProcessing(userId: string, sessionId: string): void {
    this.events.processing(userId, sessionId);
  }

  sendSessionComplete(userId: string, sessionId: string): void {
    this.lifecycle.complete(sessionId);
    this.events.complete(userId, sessionId);
  }

  sendSessionConcluding(
    userId: string,
    payload: SessionConcludingPayload,
  ): void {
    this.events.concluding(userId, payload);
  }

  sendSessionTerminated(
    userId: string,
    payload: SessionTerminatedPayload,
  ): void {
    this.events.terminated(userId, payload);
  }

  @SubscribeMessage('session:join')
  async handleSessionJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: { sessionId: string; recoverTurnId?: string; audioFormat?: string },
  ): Promise<{ acknowledged: boolean }> {
    this.connections.assertTokenActive(client);
    await this.connections.assertNotRevoked(client);
    const audioFormat = parseAudioUplinkFormat(data?.audioFormat);
    if (audioFormat === null) throw new WsException('Invalid audioFormat');
    const session = await this.rooms.join(client, data?.sessionId);
    this.connections.extendForLiveSession(client);
    this.activity.touch(data.sessionId, true);
    this.activity.touchInput(data.sessionId);
    client.data.audioFormat = audioFormat;
    this.audioIngress.setAudioFormat(data.sessionId, audioFormat);
    this.audioIngress.resumeSession(data.sessionId);
    this.tts.initializeSession(data.sessionId, session.started_at);
    const userId = client.data?.userId as string | undefined;
    const recoverTurnId = data?.recoverTurnId?.trim();
    if (userId && recoverTurnId) {
      await this.lifecycle.replayDelivered(
        userId,
        data.sessionId,
        recoverTurnId,
      );
    }
    return { acknowledged: true };
  }

  @SubscribeMessage('session:joined')
  handleSessionJoined(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    return this.lifecycle.handleJoined(client, data);
  }

  async cacheSessionQuestion(
    sessionId: string,
    entry: {
      questionText: string;
      questionId: string;
      turnId: string;
      topic?: string;
      voiceId: string;
    },
  ): Promise<'created' | 'pending_same' | 'delivered'> {
    return this.lifecycle.cacheQuestion(sessionId, entry);
  }

  /**
   * Heartbeat from the room when the candidate uses mouse / keyboard. Speech is
   * heard by the server on its own; this makes both sides agree on what counts
   * as "input" for the 3-minute idle rule.
   */
  @SubscribeMessage('session:input')
  handleSessionInput(@ConnectedSocket() client: Socket): void {
    if (!client.data?.userId) throw new WsException('Not authenticated');
    this.activity.touchInput(client.data?.sessionId as string | undefined);
  }

  @SubscribeMessage('session:question_ack')
  handleQuestionAcknowledged(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { turnId?: string },
  ): Promise<{ acknowledged: boolean }> {
    // Automatic client acks are not input.
    return this.lifecycle.acknowledgeQuestion(client, data?.turnId);
  }

  @SubscribeMessage('session:ready')
  handleSessionReady(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    this.activity.touchInput(client.data?.sessionId as string | undefined);
    return this.lifecycle.handleReady(client, data);
  }

  /**
   * The room is active again after a pause: re-ask the question the candidate
   * has not answered (see HandleResumeReady). Acked so the client can retry.
   */
  @SubscribeMessage('session:resume_ready')
  handleSessionResumeReady(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: {
      sessionId?: string;
      turnId?: string | null;
      awaitingResponse?: boolean;
    },
  ): Promise<{ acknowledged: boolean; replayed: string }> {
    this.connections.assertTokenActive(client);
    this.activity.touchInput(client.data?.sessionId as string | undefined);
    return this.lifecycle.handleResumeReady(client, data);
  }

  /** "Finish answer" pressed: release the active turn's held-back short final. */
  @SubscribeMessage('answer:finalize')
  handleAnswerFinalize(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string; turnId?: string },
  ): Promise<{ flushed: boolean }> {
    this.connections.assertTokenActive(client);
    this.activity.touchInput(client.data?.sessionId as string | undefined);
    return this.lifecycle.handleAnswerFinalize(client, data);
  }

  @SubscribeMessage('session:no_answer')
  handleSessionNoAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: { questionId?: string; turnId?: string; questionIndex?: number },
  ): Promise<void> {
    // The client raises no_answer itself after silence: not input.
    return this.lifecycle.handleNoAnswer(client, data);
  }

  @SubscribeMessage('tts:playback_finished')
  handleTtsPlaybackFinished(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: { sessionId?: string; questionId?: string; turnId?: string },
  ): Promise<void> {
    return this.lifecycle.handlePlaybackFinished(client, data);
  }

  handleFlowControlSignal(sessionId: string, signal: FlowState): void {
    this.audioIngress.handleFlowControl(sessionId, signal);
  }

  getFlowController(sessionId: string) {
    return this.audioIngress.getFlowController(sessionId);
  }

  @SubscribeMessage('media:recording_clock')
  handleRecordingClock(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string; elapsedMs?: number },
  ): void {
    const sessionId = this.joinedSessionId(client, data?.sessionId);
    this.tts.recordClock(
      sessionId,
      Math.max(0, Math.floor(Number(data?.elapsedMs) || 0)),
    );
  }

  @SubscribeMessage('media:tts_playhead')
  handleTtsPlayhead(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: { sessionId?: string; questionId?: string; elapsedMs?: number },
  ): void {
    const sessionId = this.joinedSessionId(client, data?.sessionId);
    const questionId =
      typeof data?.questionId === 'string' ? data.questionId.trim() : '';
    if (!questionId) throw new WsException('questionId required');
    this.tts.applyPlayhead(
      sessionId,
      questionId,
      Math.max(0, Math.floor(Number(data?.elapsedMs) || 0)),
    );
  }

  requestTTS(
    userId: string,
    sessionId: string,
    text: string,
    voiceId = 'default',
    questionId = '',
    turnId = '',
  ): void {
    this.lifecycle.requestTts(
      userId,
      sessionId,
      text,
      voiceId,
      questionId,
      turnId,
    );
  }

  beginSessionConcluding(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId = 'en',
    questionId = '',
  ): void {
    this.lifecycle.beginConcluding(
      userId,
      sessionId,
      message,
      fallbackTtlMs,
      voiceId,
      questionId,
    );
  }

  /**
   * Session-scoped media events trust only the session this socket joined
   * (ownership verified in session:join). A client-supplied sessionId may
   * only restate it — never redirect writes to another candidate's session.
   */
  private joinedSessionId(client: Socket, requested?: unknown): string {
    if (!client.data?.userId) throw new WsException('Not authenticated');
    const joined = client.data?.sessionId as string | undefined;
    if (!joined) throw new WsException('Must join a session first');
    if (requested !== undefined && requested !== null && requested !== joined)
      throw new WsException('Forbidden');
    return joined;
  }
}
