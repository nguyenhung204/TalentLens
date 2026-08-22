import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
  WsException,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { ACCESS_TOKEN_COOKIE, parseCookieHeader } from '../auth/auth-cookies';
import { CREDENTIALED_CORS } from '../common/cors-origins';
import { JwtService } from '../auth/jwt.service';
import { SessionQueryService } from '../interviews/session-query.service';
import { SttHotwordsService } from '../interviews/stt-hotwords.service';
import type { SessionRealtimeNotifier } from '../interviews/session-realtime.notifier';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import {
  TranscriptPayload,
  SessionQuestionPayload,
  SessionEvaluationPayload,
  StreamStatusPayload,
  StreamDataLossPayload,
  SessionInterruptedPayload,
  SessionResumedPayload,
  SessionProcessingPayload,
  SessionConcludingPayload,
  SessionTerminatedPayload,
} from './interfaces';
import { AudioFlowController, FlowState } from './audio-flow-controller';
import { AudioStreamManager, AudioStreamCallbacks } from './audio-stream-manager';
import {
  clearAssembledEmitsForSession,
  shouldEmitAudioAssembled,
} from './audio-assembled-dedupe';
import { SessionConcludingCoordinator } from './session-concluding.coordinator';
import { evaluateTranscriptFinal } from './transcript-final-gate';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from './listening-question';
import { TTSRequest } from '../../../generated/ts/ai_service';

@WebSocketGateway({
  cors: CREDENTIALED_CORS,
  namespace: '/interview',
})
export class RealtimeGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    SessionRealtimeNotifier
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  /** Per-session audio flow controllers for buffering and flow control. */
  private readonly flowControllers = new Map<string, AudioFlowController>();

  /**
   * Last question/greeting emitted per session, so late joiners (socket
   * reconnect, page reload, joined-gate timeout) can have it replayed
   * instead of losing it forever.
   */
  private readonly lastQuestionBySession = new Map<
    string,
    { questionText: string; questionId: string; topic?: string; voiceId: string }
  >();

  /** Question id currently used to label answer-audio assembly (listening window). */
  private readonly listeningQuestionBySession = new Map<string, string>();

  /**
   * Session-clock epoch (Date.now at first room join / recording start).
   * Used so TTS adelay aligns with the continuous PiP timeline.
   * Prefer {@link recordingClock} when the client reports MediaRecorder elapsed.
   */
  private readonly sessionStartedAt = new Map<string, number>();

  /**
   * Client MediaRecorder timeline SoT: elapsedMs at wallMs.
   * Provisional tts_start_ms = elapsedMs + (Date.now() - wallMs) at requestTTS.
   * Final adelay comes from {@link handleTtsPlayhead} (when speech is audible).
   */
  private readonly recordingClock = new Map<
    string,
    { elapsedMs: number; wallMs: number }
  >();

  /** In-flight playhead correction retries (persist may land after first audible). */
  private readonly ttsPlayheadRetryTimers = new Map<string, NodeJS.Timeout>();

  /**
   * Sessions currently proctor-paused. In-flight workflow soft-turns must not
   * start new TTS after interrupt (client also drops chunks, but cancel+skip
   * here stops the "keeps talking after Esc" path at the source).
   */
  private readonly ttsSuspendedSessions = new Set<string>();
  private readonly sessionConcluding = new SessionConcludingCoordinator();
  private readonly noAnswerIndexBySession = new Map<string, number>();
  private readonly transcriptCoalesceBySession = new Map<string, string>();
  private readonly assembledEmitBySessionKey = new Map<string, number>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly audioStreamManager: AudioStreamManager,
    private readonly sessionQuery: SessionQueryService,
    private readonly sttHotwordsService: SttHotwordsService,
    private readonly grpcClientService: GrpcClientService,
  ) {}

  afterInit(): void {
    this.logger.log('Realtime Gateway initialized');
  }

  handleConnection(client: Socket): void {
    try {
      const token = this.extractToken(client);
      if (!token) {
        this.logger.warn(`Client ${client.id} connection rejected: no token`);
        client.emit('error', { message: 'Authentication required' });
        client.disconnect(true);
        return;
      }

      const payload = this.jwtService.verify(token);
      if (!payload) {
        this.logger.warn(
          `Client ${client.id} connection rejected: invalid token`,
        );
        client.emit('error', { message: 'Invalid or expired token' });
        client.disconnect(true);
        return;
      }

      // Attach user info to socket data
      client.data.userId = payload.sub;
      client.data.roles = payload.roles;

      // Join user-specific room for targeted events
      client.join(`user:${payload.sub}`);

      this.logger.log(
        `Client ${client.id} connected (userId: ${payload.sub})`,
      );

      // Notify client of successful connection
      client.emit('stream:status', { status: 'connected' } as StreamStatusPayload);
    } catch (error) {
      this.logger.error(
        `Client ${client.id} connection error: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      client.emit('error', { message: 'Connection failed' });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    this.logger.log(
      `Client ${client.id} disconnected (userId: ${client.data?.userId ?? 'unknown'})`,
    );

    // Dispose flow controller for this session if it exists
    const sessionId = client.data?.sessionId;
    if (sessionId) {
      // Multi-tab / reconnect: only tear down session-scoped state when no
      // other sockets remain in the session room (preserve PiP clock + listening).
      const othersRemain = this.countSessionSockets(sessionId, client.id) > 0;
      if (othersRemain) {
        this.logger.debug(
          `Session ${sessionId} still has other sockets; skipping full teardown`,
        );
        return;
      }

      this.noAnswerIndexBySession.delete(sessionId);
      this.transcriptCoalesceBySession.delete(sessionId);
      this.listeningQuestionBySession.delete(sessionId);
      this.sessionStartedAt.delete(sessionId);
      this.recordingClock.delete(sessionId);
      this.clearTtsPlayheadRetries(sessionId);
      this.sessionConcluding.clear(sessionId);
      const controller = this.flowControllers.get(sessionId);
      if (controller) {
        controller.dispose();
        this.flowControllers.delete(sessionId);
      }

      // End the gRPC audio stream for this session
      this.audioStreamManager.endStream(sessionId);
      clearAssembledEmitsForSession(this.assembledEmitBySessionKey, sessionId);
    }
  }

  /**
   * Handle incoming audio chunks from the client.
   * Binary audio data is forwarded to the AI Service for transcription,
   * or buffered if the AI Service has signaled WAIT.
   */
  @SubscribeMessage('audio:chunk')
  handleAudioChunk(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: Buffer,
  ): void {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }

    if (!Buffer.isBuffer(data) && !((data as unknown) instanceof ArrayBuffer)) {
      throw new WsException('Invalid audio data: expected binary');
    }

    const sessionId = client.data.sessionId;
    if (sessionId) {
      const controller = this.getOrCreateFlowController(
        sessionId,
        client.data.userId,
        client.data.languagePreference,
        client.data.sttHotwords,
      );
      controller.handleChunk(Buffer.isBuffer(data) ? data : Buffer.from(data));
    } else {
      // No session joined yet — reject audio streaming without a session
      throw new WsException('Must join a session before streaming audio');
    }
  }

  /**
   * Forward audio response (TTS) from the AI Service to the client.
   */
  sendAudioResponse(userId: string, audioData: Buffer): void {
    this.server.to(`user:${userId}`).emit('audio:response', audioData);
  }

  /**
   * Forward partial transcript to the client.
   */
  sendTranscriptPartial(userId: string, text: string): void {
    const payload: TranscriptPayload = { text, isFinal: false };
    this.server.to(`user:${userId}`).emit('transcript:partial', payload);
  }

  /**
   * Forward final transcript to the client.
   */
  sendTranscriptFinal(userId: string, text: string): void {
    const payload: TranscriptPayload = { text, isFinal: true };
    this.server.to(`user:${userId}`).emit('transcript:final', payload);
  }

  /**
   * Send a new question to the client.
   */
  sendSessionQuestion(
    userId: string,
    questionText: string,
    questionId: string,
    topic?: string,
  ): void {
    const payload: SessionQuestionPayload = { questionText, questionId, topic };
    this.server.to(`user:${userId}`).emit('session:question', payload);
  }

  /**
   * Send evaluation result to the client.
   */
  sendSessionEvaluation(
    userId: string,
    score: number,
    feedback: string,
  ): void {
    const payload: SessionEvaluationPayload = { score, feedback };
    this.server.to(`user:${userId}`).emit('session:evaluation', payload);
  }

  /**
   * Send stream status notification to the client.
   */
  sendStreamStatus(
    userId: string,
    status: 'connected' | 'buffering' | 'disconnected',
  ): void {
    const payload: StreamStatusPayload = { status };
    this.server.to(`user:${userId}`).emit('stream:status', payload);
  }

  /**
   * Notify the client of data loss due to buffer overflow.
   */
  sendStreamDataLoss(userId: string, droppedBytes: number): void {
    const payload: StreamDataLossPayload = { droppedBytes };
    this.server.to(`user:${userId}`).emit('stream:data_loss', payload);
  }

  /** Latch TTS suspend + cancel in-flight stream (idempotent). */
  ensureTtsSuspended(sessionId: string): void {
    if (!sessionId) return;
    this.ttsSuspendedSessions.add(sessionId);
    this.audioStreamManager.cancelTTS(sessionId);
  }

  /** Notify client that session was interrupted due to proctoring violation. */
  sendSessionInterrupted(
    userId: string,
    payload: SessionInterruptedPayload,
  ): void {
    // Stop any in-flight greeting/question TTS so audio does not keep playing
    // while the candidate sees the "interview paused" modal.
    if (payload?.sessionId) {
      this.ensureTtsSuspended(payload.sessionId);
      this.logger.log(
        `Session ${payload.sessionId} interrupted — TTS suspended/cancelled`,
      );
    }
    this.server.to(`user:${userId}`).emit('session:interrupted', payload);
  }

  /** Notify client that session can resume from checkpoint. */
  sendSessionResumed(userId: string, payload: SessionResumedPayload): void {
    if (payload?.sessionId) {
      this.ttsSuspendedSessions.delete(payload.sessionId);
      this.logger.log(`Session ${payload.sessionId} resumed — TTS unsuspended`);
    }
    this.server.to(`user:${userId}`).emit('session:resumed', payload);
    // Soft-turns / questions that arrived while paused were cached but not
    // spoken — replay the latest pending turn so the candidate hears it.
    if (payload?.sessionId) {
      this.replayPendingQuestion(userId, payload.sessionId);
    }
  }

  /** True when proctor pause has latched TTS for this session. */
  isTtsSuspended(sessionId: string): boolean {
    return this.ttsSuspendedSessions.has(sessionId);
  }

  /**
   * Replay the latest cached question + TTS after resume / late join.
   * No-op when nothing is pending or TTS is still suspended.
   */
  replayPendingQuestion(userId: string, sessionId: string): void {
    if (this.ttsSuspendedSessions.has(sessionId)) {
      return;
    }
    const pending = this.lastQuestionBySession.get(sessionId);
    if (!pending?.questionText || !pending.questionId) {
      return;
    }
    // A closing turn is a goodbye, not an answerable question. Replaying it as
    // a question drops the candidate back into a "Question N / listening" state
    // (see re-join bug). Re-run the concluding handshake instead.
    if (this.isClosingTurn(pending.questionId, pending.topic)) {
      this.logger.log(
        `Replaying closing turn as concluding for session ${sessionId}`,
      );
      this.replayConcludingTurn(userId, sessionId, pending);
      return;
    }
    this.logger.log(
      `Replaying pending question ${pending.questionId} (topic=${pending.topic ?? 'n/a'}) after resume for session ${sessionId}`,
    );
    this.sendSessionQuestion(
      userId,
      pending.questionText,
      pending.questionId,
      pending.topic,
    );
    try {
      this.requestTTS(
        userId,
        sessionId,
        pending.questionText,
        pending.voiceId,
        pending.questionId,
      );
    } catch (error) {
      this.logger.warn(
        `Resume TTS replay failed for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** A closing/goodbye turn must never be replayed as an answerable question. */
  private isClosingTurn(questionId?: string, topic?: string): boolean {
    if ((topic ?? '').toLowerCase() === 'closing') {
      return true;
    }
    return toMainListeningQuestionId(questionId ?? '')
      .toLowerCase()
      .endsWith('-closing');
  }

  /** Re-arm the concluding handshake for a cached closing turn on rejoin/resume. */
  private replayConcludingTurn(
    userId: string,
    sessionId: string,
    pending: { questionText: string; questionId: string; voiceId: string },
  ): void {
    const words = pending.questionText.split(/\s+/).filter(Boolean).length;
    const estimatedTtsDurationMs = Math.max(2500, words * 420);
    this.beginSessionConcluding(
      userId,
      sessionId,
      pending.questionText,
      estimatedTtsDurationMs + 3000,
      pending.voiceId,
      pending.questionId,
    );
  }

  /**
   * Positive heartbeat: the candidate's answer reached the workflow and the
   * next turn is being generated. Lets the client show "thinking" with
   * confidence instead of guessing whether the pipeline died.
   */
  sendSessionProcessing(userId: string, sessionId: string): void {
    this.server
      .to(`user:${userId}`)
      .emit('session:processing', { sessionId } as SessionProcessingPayload);
  }

  /** Notify client that interview ended (no realtime evaluation). */
  sendSessionComplete(userId: string, sessionId: string): void {
    this.lastQuestionBySession.delete(sessionId);
    this.listeningQuestionBySession.delete(sessionId);
    this.ttsSuspendedSessions.delete(sessionId);
    this.noAnswerIndexBySession.delete(sessionId);
    this.transcriptCoalesceBySession.delete(sessionId);
    this.sessionStartedAt.delete(sessionId);
    this.recordingClock.delete(sessionId);
    this.clearTtsPlayheadRetries(sessionId);
    this.sessionConcluding.clear(sessionId);
    clearAssembledEmitsForSession(this.assembledEmitBySessionKey, sessionId);
    this.server.to(`user:${userId}`).emit('session:complete', { sessionId });
  }

  sendSessionConcluding(userId: string, payload: SessionConcludingPayload): void {
    this.server.to(`user:${userId}`).emit('session:concluding', payload);
  }

  sendSessionTerminated(userId: string, payload: SessionTerminatedPayload): void {
    this.server.to(`user:${userId}`).emit('session:terminated', payload);
  }

  /**
   * Allow a client to join a specific session room.
   */
  @SubscribeMessage('session:join')
  async handleSessionJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId: string },
  ): Promise<void> {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }

    if (!data?.sessionId) {
      throw new WsException('Session ID required');
    }

    let session;
    try {
      session = await this.sessionQuery.getSession(data.sessionId);
    } catch {
      throw new WsException('Session not found');
    }
    if (!session || session.user_id !== client.data.userId) {
      throw new WsException('Forbidden');
    }

    client.data.sessionId = data.sessionId;
    client.join(`session:${data.sessionId}`);
    if (!this.sessionStartedAt.has(data.sessionId)) {
      // Prefer DB started_at so reconnect / late join keep a stable PiP clock.
      const fromDb = session.started_at
        ? new Date(session.started_at).getTime()
        : NaN;
      this.sessionStartedAt.set(
        data.sessionId,
        Number.isFinite(fromDb) ? fromDb : Date.now(),
      );
    }

    // Resolve the session's language preference so the STT stream can be
    // created with a forced transcription language instead of auto-detect.
    // Hotwords (cap STT_HOTWORD_CAP, entity reserve STT_ENTITY_RESERVED)
    // are hydrated once for a stable Whisper prompt.
    try {
      client.data.languagePreference = session.language_preference;
      client.data.sttHotwords =
        await this.sttHotwordsService.getSttHotwordsForSession(data.sessionId);
    } catch {
      client.data.languagePreference = undefined;
      client.data.sttHotwords = undefined;
    }

    this.logger.log(
      `Client ${client.id} joined session ${data.sessionId}` +
        (client.data.languagePreference
          ? ` (language: ${client.data.languagePreference})`
          : '') +
        (Array.isArray(client.data.sttHotwords) && client.data.sttHotwords.length
          ? ` (hotwords: ${client.data.sttHotwords.join(',')})`
          : ''),
    );
  }

  /**
   * Candidate has pressed Start and unlocked audio — safe to emit greeting/TTS.
   * Separated from session:join so greeting is not generated before Autoplay unlock.
   */
  @SubscribeMessage('session:joined')
  async handleSessionJoined(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string },
  ): Promise<void> {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }

    const sessionId = data?.sessionId ?? client.data.sessionId;
    if (!sessionId) {
      throw new WsException('Session ID required');
    }

    let session;
    try {
      session = await this.sessionQuery.getSession(sessionId);
      if (!session || session.user_id !== client.data.userId) {
        throw new WsException('Forbidden');
      }
    } catch (error) {
      if (error instanceof WsException) {
        throw error;
      }
      throw new WsException('Session not found');
    }

    // Terminal system failure — do not pretend the interview completed.
    if (session.status === 'system_failed') {
      client.emit('session:terminated', {
        sessionId,
        reason: 'system',
      });
      return;
    }
    if (
      session.status === 'completed' ||
      session.status === 'awaiting_media' ||
      session.status === 'evaluating'
    ) {
      client.emit('session:complete', { sessionId });
      return;
    }
    // Forfeited / paused: do not signal the workflow; client stays on current UI.

    if (
      session.status === 'forfeited' ||
      session.status === 'paused'
    ) {
      return;
    }

    try {
      await this.grpcClientService.callNotifyCandidateEvent({
        sessionId,
        eventType: 'joined',
      });
      this.logger.log(
        `Client ${client.id} signaled joined (ready for greeting) for session ${sessionId}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to notify candidate joined for session ${sessionId}: ${message}`,
      );
      // Workflow already gone — distinguish success completion vs system error.
      if (/already completed|not found/i.test(message)) {
        try {
          const latest = await this.sessionQuery.getSession(sessionId);
          if (latest.status === 'system_failed') {
            client.emit('session:terminated', {
              sessionId,
              reason: 'system',
            });
            return;
          }
          if (
            latest.status === 'completed' ||
            latest.status === 'awaiting_media' ||
            latest.status === 'evaluating'
          ) {
            client.emit('session:complete', { sessionId });
            return;
          }
        } catch {
          // fall through to conservative system termination
        }
        // Interviewing/created but workflow died without a status update yet —
        // treat as infrastructure failure, not a successful complete.
        client.emit('session:terminated', {
          sessionId,
          reason: 'system',
        });
        return;
      }
    }

    // Replay the pending question/greeting if it was emitted before this
    // client was connected (e.g. joined-gate timeout or socket reconnect).
    const pending = this.lastQuestionBySession.get(sessionId);
    if (pending) {
      const userId = client.data.userId as string;
      // Closing turn on rejoin: conclude, never re-ask (avoids "Question N /
      // listening" on the goodbye message).
      if (this.isClosingTurn(pending.questionId, pending.topic)) {
        this.logger.log(
          `Replaying closing turn as concluding on rejoin for session ${sessionId}`,
        );
        this.replayConcludingTurn(userId, sessionId, pending);
        return;
      }
      this.logger.log(
        `Replaying pending question ${pending.questionId} (topic=${pending.topic ?? 'n/a'}) to session ${sessionId}`,
      );
      this.sendSessionQuestion(
        userId,
        pending.questionText,
        pending.questionId,
        pending.topic,
      );
      try {
        this.requestTTS(
          userId,
          sessionId,
          pending.questionText,
          pending.voiceId,
          pending.questionId,
        );
      } catch (error) {
        this.logger.warn(
          `Replay TTS failed for session ${sessionId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  /**
   * Remember the latest question/greeting for a session so it can be
   * replayed to clients that join after it was emitted.
   */
  cacheSessionQuestion(
    sessionId: string,
    entry: { questionText: string; questionId: string; topic?: string; voiceId: string },
  ): void {
    this.lastQuestionBySession.set(sessionId, entry);
    // Drop pending coalesce on turn change — flush to client if possible so
    // short speech is not silently discarded.
    const userId = this.getSessionUserId(sessionId);
    if (userId) {
      this.flushCoalescedTranscript(sessionId, userId);
    } else {
      this.transcriptCoalesceBySession.delete(sessionId);
    }
  }

  /**
   * Ensure the authenticated socket owns the interview session.
   * Prefer joined sessionId from client.data when available.
   */
  private async assertSessionOwner(
    client: Socket,
    sessionId: string,
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) {
      throw new WsException('Not authenticated');
    }
    const joined = client.data?.sessionId as string | undefined;
    if (joined && joined !== sessionId) {
      throw new WsException('Forbidden');
    }
    try {
      const session = await this.sessionQuery.getSession(sessionId);
      if (!session || session.user_id !== userId) {
        throw new WsException('Forbidden');
      }
    } catch (error) {
      if (error instanceof WsException) {
        throw error;
      }
      throw new WsException('Session not found');
    }
  }

  /**
   * Candidate confirmed they are ready to begin after the greeting turn.
   */
  @SubscribeMessage('session:ready')
  async handleSessionReady(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string },
  ): Promise<void> {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }

    // Prefer joined session (same IDOR pattern as session:no_answer).
    const sessionId =
      (client.data.sessionId as string | undefined) ?? data?.sessionId;
    if (!sessionId) {
      throw new WsException('Session ID required');
    }
    await this.assertSessionOwner(client, sessionId);

    // Barge-in: candidate pressed "I'm ready" — stop the greeting TTS so late
    // chunks don't keep playing under the first question.
    this.audioStreamManager.cancelTTS(sessionId);

    try {
      await this.grpcClientService.callNotifyCandidateEvent({
        sessionId,
        eventType: 'ready',
      });
      this.logger.log(
        `Client ${client.id} signaled ready for session ${sessionId}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify candidate ready for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new WsException('Failed to signal ready');
    }
  }

  /**
   * Candidate silence timeout — forward empty answer so the workflow can
   * RouteNextTurn (encourage / clarify / next) without a transcript.
   *
   * sessionId MUST come from authenticated socket join (client.data), never
   * from the client payload (IDOR prevention).
   */
  @SubscribeMessage('session:no_answer')
  async handleSessionNoAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { questionId?: string; questionIndex?: number },
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    if (!userId) {
      throw new WsException('Not authenticated');
    }

    const sessionId = client.data.sessionId as string | undefined;
    if (!sessionId) {
      throw new WsException('Must join a session before signaling no_answer');
    }

    const questionId = data?.questionId;
    const questionIndex = Number.isFinite(data?.questionIndex)
      ? Number(data?.questionIndex)
      : null;
    if (questionIndex != null) {
      const last = this.noAnswerIndexBySession.get(sessionId);
      if (last === questionIndex) {
        this.logger.debug(
          `Ignoring repeated no_answer for session ${sessionId} question_index ${questionIndex}`,
        );
        return;
      }
      this.noAnswerIndexBySession.set(sessionId, questionIndex);
    }

    if (!questionId) {
      throw new WsException('questionId required');
    }

    try {
      const session = await this.sessionQuery.getSession(sessionId);
      if (session.user_id !== userId) {
        throw new WsException('Forbidden');
      }
      // Ignore no_answer while paused/forfeited — client may race interrupt.
      if (
        session.status === 'paused' ||
        session.status === 'forfeited' ||
        session.status === 'completed' ||
        session.status === 'awaiting_media' ||
        session.status === 'evaluating' ||
        session.status === 'system_failed'
      ) {
        this.logger.debug(
          `Ignoring no_answer for session ${sessionId} (status=${session.status})`,
        );
        return;
      }

      // Prefer coalesced short speech over empty no_answer — otherwise
      // stacked weak finals are discarded on silence timeout.
      const coalesced =
        this.transcriptCoalesceBySession.get(sessionId)?.trim() ?? '';
      this.transcriptCoalesceBySession.delete(sessionId);
      if (coalesced) {
        await this.grpcClientService.callSubmitAnswer({
          sessionId,
          questionId,
          answerText: coalesced,
          answerAudioPath: '',
          answerDurationMs: 0,
        });
        this.sendTranscriptFinal(userId, coalesced);
        this.logger.log(
          `Client ${client.id} no_answer promoted coalesced transcript ` +
            `for session ${sessionId} question ${questionId}`,
        );
        return;
      }

      await this.grpcClientService.callSubmitAnswer({
        sessionId,
        questionId,
        answerText: '',
        answerAudioPath: '',
        answerDurationMs: 0,
      });
      this.logger.log(
        `Client ${client.id} signaled no_answer for session ${sessionId} question ${questionId}`,
      );
    } catch (error) {
      if (error instanceof WsException) {
        throw error;
      }
      this.logger.warn(
        `Failed to forward no_answer for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  @SubscribeMessage('tts:playback_finished')
  async handleTtsPlaybackFinished(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string; questionId?: string },
  ): Promise<void> {
    const userId = client.data?.userId as string | undefined;
    // Prefer joined session — never finalize another session from client payload alone.
    const sessionId =
      (client.data?.sessionId as string | undefined) ?? data?.sessionId;
    if (!userId || !sessionId) return;
    try {
      await this.assertSessionOwner(client, sessionId);
    } catch {
      this.logger.warn(
        `Ignoring tts:playback_finished for session ${sessionId} (ownership)`,
      );
      return;
    }
    // Concluding handshake (no-op when not concluding).
    this.finalizeConcludingSession(sessionId, 'handshake');

    // Open / rotate the listening audio stream onto the question that just
    // finished speaking so mic assembly maps to the correct interview_qa row.
    // Server-authoritative: prefer pending cache over client payload (stale
    // soft-turn ids / client bugs must not remap assembly).
    const pending = this.lastQuestionBySession.get(sessionId);
    const rawId =
      pending?.questionId?.trim() || data?.questionId?.trim() || '';
    const questionId = toMainListeningQuestionId(rawId);
    if (!questionId) return;
    if (isNonAnswerListeningId(questionId)) {
      this.logger.debug(
        `Skipping listening rotate for non-answer turn ${questionId} session=${sessionId}`,
      );
      return;
    }

    const prev = this.listeningQuestionBySession.get(sessionId);
    if (prev === questionId) return;

    this.listeningQuestionBySession.set(sessionId, questionId);
    const languagePreference = client.data?.languagePreference as
      | string
      | undefined;
    const sttHotwords = client.data?.sttHotwords as string[] | undefined;
    const callbacks = this.createStreamCallbacks(sessionId, userId);
    this.audioStreamManager.rotateListeningStream(
      sessionId,
      questionId,
      callbacks,
      languagePreference,
      sttHotwords,
    );
    // Ensure flow controller forwards onto the rotated stream.
    this.getOrCreateFlowController(
      sessionId,
      userId,
      languagePreference,
      sttHotwords,
    );
  }

  /** Flush pending coalesce buffer as transcript:final (turn change / teardown). */
  private flushCoalescedTranscript(sessionId: string, userId: string): void {
    const buf = this.transcriptCoalesceBySession.get(sessionId)?.trim() ?? '';
    this.transcriptCoalesceBySession.delete(sessionId);
    if (!buf) return;
    this.sendTranscriptFinal(userId, buf);
  }

  /**
   * Count sockets currently in the session room, optionally excluding one id
   * (the disconnecting client may still appear in the adapter briefly).
   */
  private countSessionSockets(
    sessionId: string,
    excludeSocketId?: string,
  ): number {
    const rooms = this.server?.sockets?.adapter?.rooms;
    const sessionRoom = rooms?.get(`session:${sessionId}`);
    if (!sessionRoom) return 0;
    let n = 0;
    for (const id of sessionRoom) {
      if (excludeSocketId && id === excludeSocketId) continue;
      n++;
    }
    return n;
  }

  /**
   * Handle a flow control signal from the AI Service for a given session.
   * Called by the gRPC bidirectional stream handler when AI Service sends READY/WAIT.
   */
  handleFlowControlSignal(sessionId: string, signal: FlowState): void {
    const controller = this.flowControllers.get(sessionId);
    if (controller) {
      controller.handleFlowSignal(signal);

      // Notify client of buffering status
      const userId = this.getSessionUserId(sessionId);
      if (userId) {
        if (signal === FlowState.WAIT) {
          this.sendStreamStatus(userId, 'buffering');
        } else {
          this.sendStreamStatus(userId, 'connected');
        }
      }
    }
  }

  /**
   * Get the flow controller for a session (for testing/external access).
   */
  getFlowController(sessionId: string): AudioFlowController | undefined {
    return this.flowControllers.get(sessionId);
  }

  /**
   * Get or create a flow controller for the given session.
   * The onForward callback sends chunks through the gRPC bidirectional stream.
   */
  private getOrCreateFlowController(
    sessionId: string,
    userId: string,
    languagePreference?: string,
    sttHotwords?: string[],
  ): AudioFlowController {
    let controller = this.flowControllers.get(sessionId);
    if (!controller) {
      const callbacks = this.createStreamCallbacks(sessionId, userId);

      controller = new AudioFlowController(sessionId, {
        onForward: (chunk: Buffer) => {
          // Forward chunk to AI Service via gRPC bidirectional stream
          this.audioStreamManager.sendAudioChunk(
            sessionId,
            chunk,
            callbacks,
            false,
            languagePreference,
            sttHotwords,
            this.listeningQuestionBySession.get(sessionId),
          );
        },
        onDataLoss: (droppedBytes: number) => {
          this.sendStreamDataLoss(userId, droppedBytes);
        },
        onInactivityDisconnect: () => {
          this.sendStreamStatus(userId, 'disconnected');
        },
        onActivityResume: () => {
          this.sendStreamStatus(userId, 'connected');
        },
      });
      controller.startInactivityDetection();
      this.flowControllers.set(sessionId, controller);
    }
    return controller;
  }

  /**
   * Create AudioStreamCallbacks for a given session that wire gRPC responses
   * back to the WebSocket client.
   */
  private createStreamCallbacks(
    sessionId: string,
    userId: string,
  ): AudioStreamCallbacks {
    return {
      onTranscriptPartial: (text: string) => {
        this.sendTranscriptPartial(userId, text);
      },
      onTranscriptFinal: (text: string) => {
        const evaluated = evaluateTranscriptFinal(
          sessionId,
          text,
          this.transcriptCoalesceBySession,
          this.logger,
        );
        if (!evaluated.shouldSubmit) {
          return;
        }
        this.sendTranscriptFinal(userId, evaluated.cleanText);
      },
      onFlowControl: (signal: FlowState) => {
        this.handleFlowControlSignal(sessionId, signal);
      },
      onAudioAssembled: (
        assembledSessionId: string,
        questionId: string,
        minioPath: string,
      ) => {
        if (
          !shouldEmitAudioAssembled(
            this.assembledEmitBySessionKey,
            assembledSessionId || sessionId,
            questionId,
            minioPath,
            {
              onSuppressed: (key) => {
                this.logger.debug(
                  `[Gateway Dedupe] Suppressed duplicate audio.assembled for ${key}`,
                );
              },
            },
          )
        ) {
          return;
        }
        this.logger.log(
          `Audio assembled for session ${sessionId}: ${minioPath}`,
        );
        this.server
          .to(`user:${userId}`)
          .emit('audio:assembled', { sessionId, minioPath });
      },
      onTTSAudio: (audioData: Buffer) => {
        this.sendAudioResponse(userId, audioData);
      },
      onError: (error: Error) => {
        this.logger.error(
          `gRPC stream error for session ${sessionId}: ${error.message}`,
        );
        this.sendStreamStatus(userId, 'disconnected');
      },
      onEnd: () => {
        this.logger.debug(`gRPC stream ended for session ${sessionId}`);
      },
    };
  }

  /**
   * Client MediaRecorder timeline SoT for PiP TTS adelay.
   * Emit on recording start (elapsedMs=0) and after each resume with cumulative
   * recording elapsed (excluding proctor pauses).
   */
  @SubscribeMessage('media:recording_clock')
  handleRecordingClock(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string; elapsedMs?: number },
  ): void {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }
    const sessionId = data?.sessionId ?? client.data.sessionId;
    if (!sessionId) {
      throw new WsException('Session ID required');
    }
    const elapsedMs = Math.max(0, Math.floor(Number(data?.elapsedMs) || 0));
    const wallMs = Date.now();
    this.recordingClock.set(sessionId, { elapsedMs, wallMs });
    // Keep legacy epoch aligned for any code still reading sessionStartedAt.
    this.sessionStartedAt.set(sessionId, wallMs - elapsedMs);
    this.logger.debug(
      `Recording clock session=${sessionId} elapsedMs=${elapsedMs}`,
    );
  }

  /**
   * Client reports when TTS actually becomes audible (after network + prefetch
   * + AudioContext schedule). Rewrites interview_media.tts start_ms used by
   * PiP adelay — requestTTS latch is only a provisional fallback.
   */
  @SubscribeMessage('media:tts_playhead')
  handleTtsPlayhead(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    data: {
      sessionId?: string;
      questionId?: string;
      elapsedMs?: number;
    },
  ): void {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }
    const sessionId = data?.sessionId ?? client.data.sessionId;
    const questionId = String(data?.questionId ?? '').trim();
    if (!sessionId || !questionId) {
      throw new WsException('Session ID and questionId required');
    }
    const elapsedMs = Math.max(0, Math.floor(Number(data?.elapsedMs) || 0));
    const wallMs = Date.now();
    this.recordingClock.set(sessionId, { elapsedMs, wallMs });
    this.sessionStartedAt.set(sessionId, wallMs - elapsedMs);

    void this.applyTtsPlayheadWithRetry(sessionId, questionId, elapsedMs);
  }

  private clearTtsPlayheadRetries(sessionId: string): void {
    for (const [key, timer] of this.ttsPlayheadRetryTimers) {
      if (key.startsWith(`${sessionId}:`)) {
        clearTimeout(timer);
        this.ttsPlayheadRetryTimers.delete(key);
      }
    }
  }

  private async applyTtsPlayheadWithRetry(
    sessionId: string,
    questionId: string,
    elapsedMs: number,
  ): Promise<void> {
    const key = `${sessionId}:${questionId}`;
    const existing = this.ttsPlayheadRetryTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.ttsPlayheadRetryTimers.delete(key);
    }

    const maxAttempts = 15;
    const tryApply = async (attempt: number): Promise<void> => {
      try {
        const updated = await this.sessionQuery.updateTtsPlayhead(
          sessionId,
          questionId,
          elapsedMs,
        );
        if (updated > 0) {
          this.logger.log(
            `TTS playhead corrected session=${sessionId} q=${questionId} ` +
              `start_ms=${elapsedMs} rows=${updated}`,
          );
          return;
        }
      } catch (err) {
        this.logger.warn(
          `TTS playhead update failed session=${sessionId} q=${questionId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      if (attempt >= maxAttempts) {
        this.logger.warn(
          `TTS playhead gave up session=${sessionId} q=${questionId} ` +
            `start_ms=${elapsedMs} (persist row missing?)`,
        );
        return;
      }
      const delayMs = Math.min(2_000, 250 * attempt);
      const timer = setTimeout(() => {
        this.ttsPlayheadRetryTimers.delete(key);
        void tryApply(attempt + 1);
      }, delayMs);
      this.ttsPlayheadRetryTimers.set(key, timer);
    };

    await tryApply(1);
  }

  /**
   * Request TTS audio generation from the AI Service and stream back to client.
   * Called when a new interview question is generated and needs to be spoken.
   * Latches provisional session-clock tts_start_ms for offline PiP amix.
   * Client {@link handleTtsPlayhead} rewrites start_ms when speech is audible.
   */
  requestTTS(
    userId: string,
    sessionId: string,
    text: string,
    voiceId = 'default',
    questionId = '',
  ): void {
    if (this.ttsSuspendedSessions.has(sessionId)) {
      this.logger.log(
        `Skipping TTS for paused/interrupted session ${sessionId}`,
      );
      return;
    }

    const clock = this.recordingClock.get(sessionId);
    let ttsStartMs: number;
    if (clock) {
      ttsStartMs = Math.max(
        0,
        clock.elapsedMs + (Date.now() - clock.wallMs),
      );
    } else {
      let startedAt = this.sessionStartedAt.get(sessionId);
      if (startedAt === undefined) {
        startedAt = Date.now();
        this.sessionStartedAt.set(sessionId, startedAt);
      }
      ttsStartMs = Math.max(0, Date.now() - startedAt);
    }

    const ttsRequest: TTSRequest = {
      text,
      voiceId,
      sessionId,
      questionId: questionId || '',
      ttsStartMs,
    };

    // Mic send is paused during TTS; video keeps recording (session clock).
    const controller = this.flowControllers.get(sessionId);
    controller?.pauseInactivityDetection();

    const ttsStartedAt = Date.now();
    let firstChunkLogged = false;

    this.audioStreamManager.generateTTS(ttsRequest, {
      onTTSAudio: (audioData: Buffer) => {
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          this.logger.log(
            `[slo] tts_first_byte session=${sessionId} ms=${Date.now() - ttsStartedAt} ` +
              `chars=${text.length}`,
          );
        }
        this.sendAudioResponse(userId, audioData);
      },
      onError: (error: Error) => {
        if (/CANCELLED/i.test(error.message || '')) {
          this.logger.debug(
            `TTS cancelled for session ${sessionId} (superseded or barge-in)`,
          );
        } else {
          this.logger.error(
            `TTS error for session ${sessionId}: ${error.message}`,
          );
        }
        this.flowControllers.get(sessionId)?.resumeInactivityDetection();
        this.sendStreamStatus(userId, 'connected');
      },
      onEnd: () => {
        this.logger.debug(`TTS completed for session ${sessionId}`);
        this.flowControllers.get(sessionId)?.resumeInactivityDetection();
        this.sendStreamStatus(userId, 'connected');
      },
    });
  }

  beginSessionConcluding(
    userId: string,
    sessionId: string,
    message: string,
    fallbackTtlMs: number,
    voiceId = 'en',
    questionId = '',
  ): void {
    this.sessionConcluding.begin(
      userId,
      sessionId,
      message,
      fallbackTtlMs,
      voiceId,
      this.concludingHooks(),
      questionId,
    );
  }

  private finalizeConcludingSession(
    sessionId: string,
    reason: 'handshake' | 'timeout' | 'system',
  ): void {
    this.sessionConcluding.finalize(sessionId, reason, this.concludingHooks());
  }

  private concludingHooks() {
    return {
      sendSessionConcluding: (uid: string, payload: SessionConcludingPayload) =>
        this.sendSessionConcluding(uid, payload),
      requestTTS: (
        uid: string,
        sid: string,
        text: string,
        voice: string,
        questionId?: string,
      ) => this.requestTTS(uid, sid, text, voice, questionId ?? ''),
      onFinalize: (
        uid: string,
        sid: string,
        reason: 'handshake' | 'timeout' | 'system',
      ) => {
        this.noAnswerIndexBySession.delete(sid);
        this.audioStreamManager.endStream(sid);
        this.sendSessionTerminated(uid, { sessionId: sid, reason });
      },
    };
  }

  /**
   * Look up the userId associated with a session from the flow controller map.
   * This is a simplified lookup; in production this would use a session registry.
   */
  private getSessionUserId(sessionId: string): string | null {
    // Look through connected sockets for the session
    const rooms = this.server?.sockets?.adapter?.rooms;
    if (rooms) {
      const sessionRoom = rooms.get(`session:${sessionId}`);
      if (sessionRoom) {
        for (const socketId of sessionRoom) {
          const socket = this.server.sockets.sockets.get(socketId);
          if (socket?.data?.userId) {
            return socket.data.userId;
          }
        }
      }
    }
    return null;
  }

  /**
   * Extract JWT token from the handshake.
   * Browsers send the httpOnly access-token cookie automatically; the
   * auth/query/header paths remain for non-browser clients.
   */
  private extractToken(client: Socket): string | null {
    // Browser clients: httpOnly cookie attached to the handshake
    const cookieToken = parseCookieHeader(client.handshake.headers?.cookie)[
      ACCESS_TOKEN_COOKIE
    ];
    if (cookieToken) {
      return cookieToken;
    }

    // Check socket.io auth field
    const authToken = client.handshake.auth?.token;
    if (authToken && typeof authToken === 'string') {
      return authToken;
    }

    // Check query parameter
    const queryToken = client.handshake.query?.token;
    if (queryToken && typeof queryToken === 'string') {
      return queryToken;
    }

    // Check Authorization header
    const authHeader = client.handshake.headers?.authorization;
    if (authHeader && typeof authHeader === 'string') {
      const [scheme, token] = authHeader.split(' ');
      if (scheme === 'Bearer' && token) {
        return token;
      }
    }

    return null;
  }
}
