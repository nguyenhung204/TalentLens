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
import { Server, Socket } from 'socket.io';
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
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly connections: RealtimeConnectionService,
    private readonly rooms: InterviewRoomService,
    private readonly lifecycle: InterviewRealtimeLifecycleService,
    private readonly audioIngress: AudioIngressService,
    private readonly tts: TtsPlaybackService,
    private readonly events: RealtimeEventEmitter,
  ) {}

  afterInit(): void {
    this.events.bind(this.server);
    this.logger.log('Realtime Gateway initialized');
  }

  handleConnection(client: Socket): void {
    this.connections.connect(client);
  }

  handleDisconnect(client: Socket): void {
    const sessionId = client.data?.sessionId as string | undefined;
    if (!sessionId || this.countSessionSockets(sessionId, client.id) > 0) return;
    this.audioIngress.clearSession(sessionId);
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
    if (!sessionId) throw new WsException('Must join a session before streaming audio');
    this.audioIngress.handleChunk(
      sessionId,
      userId,
      Buffer.isBuffer(data) ? data : Buffer.from(data),
      client.data?.languagePreference as string | undefined,
      client.data?.sttHotwords as string[] | undefined,
    );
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

  sendSessionQuestion(userId: string, questionText: string, questionId: string, topic?: string): void {
    this.events.question(userId, { questionText, questionId, topic });
  }

  sendSessionEvaluation(userId: string, score: number, feedback: string): void {
    this.events.evaluation(userId, { score, feedback });
  }

  sendTurnProcessed(
    userId: string,
    payload: {
      sessionId: string;
      submissionId: string;
      status: 'accepted' | 'duplicate' | 'stale' | 'failed';
      appliedAction?: string;
    },
  ): void {
    this.events.turnProcessed(userId, payload);
  }

  sendStreamStatus(userId: string, status: 'connected' | 'buffering' | 'disconnected'): void {
    this.events.streamStatus(userId, status);
  }

  sendStreamDataLoss(userId: string, droppedBytes: number): void {
    this.events.dataLoss(userId, droppedBytes);
  }

  ensureTtsSuspended(sessionId: string): void {
    this.lifecycle.ensureTtsSuspended(sessionId);
  }

  sendSessionInterrupted(userId: string, payload: SessionInterruptedPayload): void {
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

  sendSessionConcluding(userId: string, payload: SessionConcludingPayload): void {
    this.events.concluding(userId, payload);
  }

  sendSessionTerminated(userId: string, payload: SessionTerminatedPayload): void {
    this.events.terminated(userId, payload);
  }

  @SubscribeMessage('session:join')
  async handleSessionJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId: string },
  ): Promise<void> {
    const session = await this.rooms.join(client, data?.sessionId);
    this.tts.initializeSession(data.sessionId, session.started_at);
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
    entry: { questionText: string; questionId: string; topic?: string; voiceId: string },
  ): Promise<'created' | 'pending_same' | 'delivered'> {
    return this.lifecycle.cacheQuestion(sessionId, entry);
  }

  @SubscribeMessage('session:question_ack')
  handleQuestionAcknowledged(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { questionId?: string },
  ): Promise<{ acknowledged: boolean }> {
    return this.lifecycle.acknowledgeQuestion(client, data?.questionId);
  }

  @SubscribeMessage('session:ready')
  handleSessionReady(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string },
  ): Promise<{ acknowledged: boolean; error?: string }> {
    return this.lifecycle.handleReady(client, data);
  }

  @SubscribeMessage('session:no_answer')
  handleSessionNoAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { questionId?: string; questionIndex?: number },
  ): Promise<void> {
    return this.lifecycle.handleNoAnswer(client, data);
  }

  @SubscribeMessage('tts:playback_finished')
  handleTtsPlaybackFinished(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string; questionId?: string },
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
    const sessionId = data?.sessionId ?? (client.data?.sessionId as string | undefined);
    if (!client.data?.userId) throw new WsException('Not authenticated');
    if (!sessionId) throw new WsException('Session ID required');
    this.tts.recordClock(sessionId, Math.max(0, Math.floor(Number(data?.elapsedMs) || 0)));
  }

  @SubscribeMessage('media:tts_playhead')
  handleTtsPlayhead(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string; questionId?: string; elapsedMs?: number },
  ): void {
    const sessionId = data?.sessionId ?? (client.data?.sessionId as string | undefined);
    const questionId = String(data?.questionId ?? '').trim();
    if (!client.data?.userId) throw new WsException('Not authenticated');
    if (!sessionId || !questionId) throw new WsException('Session ID and questionId required');
    this.tts.applyPlayhead(sessionId, questionId, Math.max(0, Math.floor(Number(data?.elapsedMs) || 0)));
  }

  requestTTS(userId: string, sessionId: string, text: string, voiceId = 'default', questionId = ''): void {
    this.lifecycle.requestTts(userId, sessionId, text, voiceId, questionId);
  }

  beginSessionConcluding(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId = 'en',
    questionId = '',
  ): void {
    this.lifecycle.beginConcluding(userId, sessionId, message, fallbackTtlMs, voiceId, questionId);
  }

  private countSessionSockets(sessionId: string, exceptId: string): number {
    const sockets = this.server?.sockets?.adapter?.rooms?.get(`session:${sessionId}`);
    if (!sockets) return 0;
    return [...sockets].filter((socketId) => socketId !== exceptId).length;
  }
}
