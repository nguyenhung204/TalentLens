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
import { JwtService } from '../auth/jwt.service';
import {
  TranscriptPayload,
  SessionQuestionPayload,
  SessionEvaluationPayload,
  StreamStatusPayload,
  StreamDataLossPayload,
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
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  /** Per-session audio flow controllers for buffering and flow control. */
  private readonly flowControllers = new Map<string, AudioFlowController>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly audioStreamManager: AudioStreamManager,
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
      const controller = this.flowControllers.get(sessionId);
      if (controller) {
        controller.dispose();
        this.flowControllers.delete(sessionId);
      }

      // End the gRPC audio stream for this session
      this.audioStreamManager.endStream(sessionId);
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
  ): void {
    const payload: SessionQuestionPayload = { questionText, questionId };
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

  /**
   * Allow a client to join a specific session room.
   */
  @SubscribeMessage('session:join')
  handleSessionJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { sessionId: string },
  ): void {
    if (!client.data?.userId) {
      throw new WsException('Not authenticated');
    }

    if (!data?.sessionId) {
      throw new WsException('Session ID required');
    }

    client.data.sessionId = data.sessionId;
    client.join(`session:${data.sessionId}`);
    this.logger.log(
      `Client ${client.id} joined session ${data.sessionId}`,
    );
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
          );
        },
        onDataLoss: (droppedBytes: number) => {
          this.sendStreamDataLoss(userId, droppedBytes);
        },
        onInactivityDisconnect: () => {
          this.sendStreamStatus(userId, 'disconnected');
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
        this.sendTranscriptFinal(userId, text);
      },
      onFlowControl: (signal: FlowState) => {
        this.handleFlowControlSignal(sessionId, signal);
      },
      onAudioAssembled: (
        _sessionId: string,
        _questionId: string,
        minioPath: string,
      ) => {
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
    const ttsRequest: TTSRequest = {
      text,
      voiceId,
      sessionId,
    };

    this.audioStreamManager.generateTTS(ttsRequest, {
      onTTSAudio: (audioData: Buffer) => {
        this.sendAudioResponse(userId, audioData);
      },
      onError: (error: Error) => {
        this.logger.error(
          `TTS error for session ${sessionId}: ${error.message}`,
        );
      },
      onEnd: () => {
        this.logger.debug(`TTS completed for session ${sessionId}`);
      },
    });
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
