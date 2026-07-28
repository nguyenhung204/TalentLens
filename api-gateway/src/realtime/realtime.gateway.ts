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
import { forwardRef, Inject, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { JwtService } from '../auth/jwt.service';
import { InterviewService } from '../interviews/interview.service';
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
import { TTSRequest } from '../../../generated/ts/ai_service';

@WebSocketGateway({
  cors: {
    origin: '*',
  },
  namespace: '/interview',
})
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private static readonly AUDIO_ASSEMBLED_DEDUPE_TTL_MS = 15_000;
  private static readonly STT_NOISE_RE =
    /^(\.|-|thank you\.|\*sad music\*|a|yes|no)$/i;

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

  /**
   * Sessions currently proctor-paused. In-flight workflow soft-turns must not
   * start new TTS after interrupt (client also drops chunks, but cancel+skip
   * here stops the "keeps talking after Esc" path at the source).
   */
  private readonly ttsSuspendedSessions = new Set<string>();
  private readonly concludingSessions = new Map<
    string,
    { userId: string; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly noAnswerIndexBySession = new Map<string, number>();
  private readonly transcriptCoalesceBySession = new Map<string, string>();
  private readonly assembledEmitBySessionKey = new Map<string, number>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly audioStreamManager: AudioStreamManager,
    @Inject(forwardRef(() => InterviewService))
    private readonly interviewService: InterviewService,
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
      this.noAnswerIndexBySession.delete(sessionId);
      this.transcriptCoalesceBySession.delete(sessionId);
      const pending = this.concludingSessions.get(sessionId);
      if (pending) {
        clearTimeout(pending.timer);
        this.concludingSessions.delete(sessionId);
      }
      const controller = this.flowControllers.get(sessionId);
      if (controller) {
        controller.dispose();
        this.flowControllers.delete(sessionId);
      }

      // End the gRPC audio stream for this session
      this.audioStreamManager.endStream(sessionId);
      for (const key of this.assembledEmitBySessionKey.keys()) {
        if (key.startsWith(`${sessionId}:`)) {
          this.assembledEmitBySessionKey.delete(key);
        }
      }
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
    this.ttsSuspendedSessions.delete(sessionId);
    this.noAnswerIndexBySession.delete(sessionId);
    this.transcriptCoalesceBySession.delete(sessionId);
    const pending = this.concludingSessions.get(sessionId);
    if (pending) {
      clearTimeout(pending.timer);
      this.concludingSessions.delete(sessionId);
    }
    for (const key of this.assembledEmitBySessionKey.keys()) {
      if (key.startsWith(`${sessionId}:`)) {
        this.assembledEmitBySessionKey.delete(key);
      }
    }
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

    client.data.sessionId = data.sessionId;
    client.join(`session:${data.sessionId}`);

    // Resolve the session's language preference so the STT stream can be
    // created with a forced transcription language instead of auto-detect.
    // Hotwords (≤5 JD tech terms) are hydrated once for a stable Whisper prompt.
    try {
      const session = await this.interviewService.getSession(data.sessionId);
      client.data.languagePreference = session?.language_preference;
      client.data.sttHotwords =
        await this.interviewService.getSttHotwordsForSession(data.sessionId);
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
      // The workflow is gone (completed, timed out, or errored) — no greeting
      // or question will ever arrive. Tell the client instead of leaving it
      // in a listening state forever.
      if (/already completed|not found/i.test(message)) {
        client.emit('session:complete', { sessionId });
        return;
      }
    }

    // Replay the pending question/greeting if it was emitted before this
    // client was connected (e.g. joined-gate timeout or socket reconnect).
    const pending = this.lastQuestionBySession.get(sessionId);
    if (pending) {
      const userId = client.data.userId as string;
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
        this.requestTTS(userId, sessionId, pending.questionText, pending.voiceId);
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
    this.transcriptCoalesceBySession.delete(sessionId);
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

    const sessionId = data?.sessionId ?? client.data.sessionId;
    if (!sessionId) {
      throw new WsException('Session ID required');
    }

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
      const session = await this.interviewService.getSession(sessionId);
      if (session.user_id !== userId) {
        throw new WsException('Forbidden');
      }
      // Ignore no_answer while paused/forfeited — client may race interrupt.
      if (
        session.status === 'paused' ||
        session.status === 'forfeited' ||
        session.status === 'completed' ||
        session.status === 'awaiting_media' ||
        session.status === 'evaluating'
      ) {
        this.logger.debug(
          `Ignoring no_answer for session ${sessionId} (status=${session.status})`,
        );
        return;
      }

      await this.grpcClientService.callSubmitAnswer({
        sessionId,
        questionId,
        answerText: '',
        answerAudioPath: '',
      });
      this.transcriptCoalesceBySession.delete(sessionId);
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
  handleTtsPlaybackFinished(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId?: string },
  ): void {
    const userId = client.data?.userId as string | undefined;
    const sessionId = (data?.sessionId ?? client.data?.sessionId) as string | undefined;
    if (!userId || !sessionId) return;
    this.finalizeConcludingSession(sessionId, 'handshake');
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
        const evaluated = this.evaluateTranscriptFinal(sessionId, text);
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
          !this.shouldEmitAudioAssembled(
            assembledSessionId || sessionId,
            questionId,
            minioPath,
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
   * Request TTS audio generation from the AI Service and stream back to client.
   * Called when a new interview question is generated and needs to be spoken.
   */
  requestTTS(userId: string, sessionId: string, text: string, voiceId = 'default'): void {
    if (this.ttsSuspendedSessions.has(sessionId)) {
      this.logger.log(
        `Skipping TTS for paused/interrupted session ${sessionId}`,
      );
      return;
    }

    const ttsRequest: TTSRequest = {
      text,
      voiceId,
      sessionId,
    };

    // FE pauses MediaRecorder during TTS — do not treat that gap as disconnect.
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
  ): void {
    const existing = this.concludingSessions.get(sessionId);
    if (existing) {
      clearTimeout(existing.timer);
      this.concludingSessions.delete(sessionId);
    }
    const boundedTtl = Math.max(4000, fallbackTtlMs);
    this.sendSessionConcluding(userId, {
      sessionId,
      message,
      fallbackTtlMs: boundedTtl,
    });
    this.requestTTS(userId, sessionId, message, voiceId);
    const timer = setTimeout(() => {
      this.finalizeConcludingSession(sessionId, 'timeout');
    }, boundedTtl);
    this.concludingSessions.set(sessionId, { userId, timer });
  }

  private finalizeConcludingSession(
    sessionId: string,
    reason: 'handshake' | 'timeout' | 'system',
  ): void {
    const pending = this.concludingSessions.get(sessionId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.concludingSessions.delete(sessionId);
    this.noAnswerIndexBySession.delete(sessionId);
    this.audioStreamManager.endStream(sessionId);
    this.sendSessionTerminated(pending.userId, { sessionId, reason });
  }

  private evaluateTranscriptFinal(
    sessionId: string,
    transcript: string,
  ): { shouldSubmit: boolean; cleanText: string; reason?: string } {
    const clean = (transcript || '').trim();
    if (!clean) {
      return { shouldSubmit: false, cleanText: '', reason: 'empty' };
    }
    if (RealtimeGateway.STT_NOISE_RE.test(clean) || clean.length < 3) {
      this.logger.warn(
        `[QualityGate] Suppressed STT noise: "${clean}" (session=${sessionId})`,
      );
      return { shouldSubmit: false, cleanText: '', reason: 'noise' };
    }
    const words = clean.split(/\s+/).filter(Boolean);
    const hasTerminalPunctuation = /[.!?]$/.test(clean);
    const currentBuffer = this.transcriptCoalesceBySession.get(sessionId) ?? '';
    if (words.length < 4 && !hasTerminalPunctuation) {
      const updated = `${currentBuffer} ${clean}`.trim();
      this.transcriptCoalesceBySession.set(sessionId, updated);
      this.logger.debug(
        `[QualityGate] Coalescing weak final (session=${sessionId}, words=${words.length})`,
      );
      return {
        shouldSubmit: false,
        cleanText: '',
        reason: 'coalesced_short_answer',
      };
    }
    const merged = `${currentBuffer} ${clean}`.trim();
    this.transcriptCoalesceBySession.delete(sessionId);
    return { shouldSubmit: true, cleanText: merged };
  }

  private shouldEmitAudioAssembled(
    sessionId: string,
    questionId: string,
    minioPath: string,
  ): boolean {
    const dedupeBase = questionId?.trim() ? questionId.trim() : minioPath;
    if (!dedupeBase) return true;
    const key = `${sessionId}:${dedupeBase}`;
    const now = Date.now();
    for (const [cacheKey, ts] of this.assembledEmitBySessionKey) {
      if (now - ts > RealtimeGateway.AUDIO_ASSEMBLED_DEDUPE_TTL_MS) {
        this.assembledEmitBySessionKey.delete(cacheKey);
      }
    }
    const last = this.assembledEmitBySessionKey.get(key);
    if (
      typeof last === 'number' &&
      now - last < RealtimeGateway.AUDIO_ASSEMBLED_DEDUPE_TTL_MS
    ) {
      this.logger.debug(
        `[Gateway Dedupe] Suppressed duplicate audio.assembled for ${key}`,
      );
      return false;
    }
    this.assembledEmitBySessionKey.set(key, now);
    return true;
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
   * Checks: auth.token, query.token, Authorization header.
   */
  private extractToken(client: Socket): string | null {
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
