import { Test, TestingModule } from '@nestjs/testing';
import { RealtimeGateway } from './realtime.gateway';
import { JwtService } from '../auth/jwt.service';
import { SessionQueryService } from '../interviews/session-query.service';
import { SttHotwordsService } from '../interviews/stt-hotwords.service';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { AudioStreamManager } from './audio-stream-manager';
import { PendingQuestionStore } from './pending-question.store';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { RealtimeConnectionService } from './realtime-connection.service';
import { TtsPlaybackService } from './tts-playback.service';
import { InterviewRoomService } from './interview-room.service';
import { AudioIngressService } from './audio-ingress.service';
import { InterviewRealtimeLifecycleService } from './interview-realtime-lifecycle.service';
import { FlowState } from './audio-flow-controller';
import { Namespace, Server, Socket } from 'socket.io';
import { REDIS_CLIENT } from '../common/redis';

// Mock the generated modules that pull in @grpc/grpc-js
jest.mock('../../../generated/ts/ai_service', () => ({
  AIServiceClient: jest.fn(),
  AIServiceServiceDefinition: {},
  AI_SERVICE_NAME: 'ai_service.AIService',
  FlowSignalType: { FLOW_SIGNAL_TYPE_UNSPECIFIED: 0, READY: 1, WAIT: 2 },
}));

jest.mock('../../../generated/ts/workflow_service', () => ({
  WorkflowServiceClient: jest.fn(),
  WorkflowServiceServiceDefinition: {},
  WORKFLOW_SERVICE_NAME: 'workflow_service.WorkflowService',
}));

jest.mock('../tracing-utils', () => ({
  injectTraceContextToGrpcMetadata: jest.fn(),
}));

describe('RealtimeGateway', () => {
  let gateway: RealtimeGateway;
  let jwtService: JwtService;
  let audioStreamManager: jest.Mocked<AudioStreamManager>;
  let grpcClient: { callNotifyCandidateEvent: jest.Mock };

  const mockJwtService = {
    verify: jest.fn(),
  };

  const mockAudioStreamManager = {
    getOrCreateStream: jest.fn(),
    sendAudioChunk: jest.fn(),
    endStream: jest.fn(),
    rotateListeningStream: jest.fn(),
    generateTTS: jest.fn(),
    cancelTTS: jest.fn(),
    hasActiveStream: jest.fn(),
    destroyAll: jest.fn(),
  };

  const mockSessionQuery = {
    getSession: jest.fn().mockResolvedValue({
      language_preference: 'vi',
      user_id: 'user-123',
    }),
    updateTtsPlayhead: jest.fn().mockResolvedValue(1),
  };

  const mockSttHotwordsService = {
    getSttHotwordsForSession: jest.fn().mockResolvedValue([]),
  };

  const mockRedis = {
    set: jest.fn().mockResolvedValue('OK'),
    get: jest.fn().mockResolvedValue(null),
    del: jest.fn().mockResolvedValue(1),
    eval: jest.fn().mockResolvedValue('created'),
  };

  const createMockSocket = (overrides: Partial<Socket> = {}): Socket => {
    const socket = {
      id: 'test-socket-id',
      data: {},
      handshake: {
        auth: {},
        query: {},
        headers: {},
      },
      join: jest.fn(),
      emit: jest.fn(),
      disconnect: jest.fn(),
      ...overrides,
    } as unknown as Socket;
    return socket;
  };

  // The gateway uses namespace '/interview', so Nest injects a Namespace:
  // `sockets` is the Map<id, Socket> itself and `adapter` is an object.
  const createMockServer = (): Namespace => {
    const toResult = {
      emit: jest.fn(),
    };
    return {
      to: jest.fn().mockReturnValue(toResult),
      adapter: { rooms: new Map() },
      sockets: new Map<string, Socket>(),
    } as unknown as Namespace;
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        RealtimeEventEmitter,
        RealtimeConnectionService,
        TtsPlaybackService,
        InterviewRoomService,
        AudioIngressService,
        InterviewRealtimeLifecycleService,
        PendingQuestionStore,
        { provide: JwtService, useValue: mockJwtService },
        { provide: AudioStreamManager, useValue: mockAudioStreamManager },
        { provide: SessionQueryService, useValue: mockSessionQuery },
        { provide: SttHotwordsService, useValue: mockSttHotwordsService },
        { provide: REDIS_CLIENT, useValue: mockRedis },
        {
          provide: GrpcClientService,
          useValue: {
            callNotifyCandidateEvent: jest
              .fn()
              .mockResolvedValue({ acknowledged: true }),
          },
        },
      ],
    }).compile();

    gateway = module.get<RealtimeGateway>(RealtimeGateway);
    jwtService = module.get<JwtService>(JwtService);
    audioStreamManager = module.get(AudioStreamManager);
    grpcClient = module.get(GrpcClientService);

    // Assign mock server
    gateway.server = createMockServer();
    gateway.afterInit();
  });

  afterEach(() => {
    // Clean up any flow controllers that have active timers
    const flowController = gateway.getFlowController('session-1');
    if (flowController) {
      flowController.dispose();
    }
    jest.clearAllMocks();
  });

  describe('handleConnection', () => {
    it('should authenticate client with the httpOnly access_token cookie', () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: {},
          headers: { cookie: 'locale=vi; access_token=cookie-token' },
        } as any,
      });
      mockJwtService.verify.mockReturnValue({
        sub: 'user-cookie',
        email: 'test@example.com',
        roles: ['candidate'],
      });
      gateway.handleConnection(client);
      expect(mockJwtService.verify).toHaveBeenCalledWith('cookie-token');
      expect(client.data.userId).toBe('user-cookie');
      expect(client.join).toHaveBeenCalledWith('user:user-cookie');
    });
    it('should prefer the cookie over an auth-field token', () => {
      const client = createMockSocket({
        handshake: {
          auth: { token: 'auth-field-token' },
          query: {},
          headers: { cookie: 'access_token=cookie-token' },
        } as any,
      });
      mockJwtService.verify.mockReturnValue({
        sub: 'user-cookie',
        email: 'test@example.com',
        roles: ['candidate'],
      });
      gateway.handleConnection(client);
      expect(mockJwtService.verify).toHaveBeenCalledWith('cookie-token');
    });
    it('should ignore the refresh cookie when authenticating', () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: {},
          headers: { cookie: 'refresh_token=refresh-only' },
        } as any,
      });
      gateway.handleConnection(client);
      expect(mockJwtService.verify).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalled();
    });
    it('should authenticate client with token from auth field', () => {
      const client = createMockSocket({
        handshake: {
          auth: { token: 'valid-token' },
          query: {},
          headers: {},
        } as any,
      });

      mockJwtService.verify.mockReturnValue({
        sub: 'user-123',
        email: 'test@example.com',
        roles: ['candidate'],
      });

      gateway.handleConnection(client);

      expect(mockJwtService.verify).toHaveBeenCalledWith('valid-token');
      expect(client.data.userId).toBe('user-123');
      expect(client.join).toHaveBeenCalledWith('user:user-123');
      expect(client.emit).toHaveBeenCalledWith('stream:status', {
        status: 'connected',
      });
    });

    it('should reject token supplied only in a query parameter', () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: { token: 'query-token' },
          headers: {},
        } as any,
      });

      gateway.handleConnection(client);

      expect(mockJwtService.verify).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('should authenticate client with token from Authorization header', () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: {},
          headers: { authorization: 'Bearer header-token' },
        } as any,
      });

      mockJwtService.verify.mockReturnValue({
        sub: 'user-789',
        email: 'test@example.com',
        roles: ['candidate'],
      });

      gateway.handleConnection(client);

      expect(mockJwtService.verify).toHaveBeenCalledWith('header-token');
      expect(client.data.userId).toBe('user-789');
    });

    it('should disconnect client with no token', () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: {},
          headers: {},
        } as any,
      });

      gateway.handleConnection(client);

      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Authentication required',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('should disconnect client with invalid token', () => {
      const client = createMockSocket({
        handshake: {
          auth: { token: 'invalid-token' },
          query: {},
          headers: {},
        } as any,
      });

      mockJwtService.verify.mockReturnValue(null);

      gateway.handleConnection(client);

      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Invalid or expired token',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });

  describe('handleAudioChunk', () => {
    it('should reject unauthenticated clients', () => {
      const client = createMockSocket();
      client.data = {};

      expect(() => {
        gateway.handleAudioChunk(client, Buffer.from('audio'));
      }).toThrow('Not authenticated');
    });

    it('should accept binary audio data from authenticated clients', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };
      const audioData = Buffer.from([0x01, 0x02, 0x03, 0x04]);

      gateway.handleAudioChunk(client, audioData);

      // Audio should be forwarded through the AudioStreamManager
      expect(mockAudioStreamManager.sendAudioChunk).toHaveBeenCalledWith(
        'session-1',
        audioData,
        expect.any(Object),
        false,
        undefined,
        undefined,
        undefined,
      );
    });

    it('should reject when no session is joined', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };
      const audioData = Buffer.from([0x01, 0x02, 0x03, 0x04]);

      expect(() => {
        gateway.handleAudioChunk(client, audioData);
      }).toThrow('Must join a session before streaming audio');
    });

    it('should reject non-binary data', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      expect(() => {
        gateway.handleAudioChunk(client, 'not binary' as any);
      }).toThrow('Invalid audio data: expected binary');
    });

    it('coalesces weak transcript finals and emits merged stable final', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };
      gateway.handleAudioChunk(client, Buffer.from([0x01]));
      const callbacks = mockAudioStreamManager.sendAudioChunk.mock
        .calls[0][2] as {
        onTranscriptFinal: (text: string) => void;
      };

      callbacks.onTranscriptFinal('yes');
      callbacks.onTranscriptFinal('I use Docker.');
      callbacks.onTranscriptFinal(
        'I have one year of experience building backend services.',
      );

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const toResults = (gateway.server.to as jest.Mock).mock.results;
      const emitFn = toResults[toResults.length - 1].value.emit as jest.Mock;
      expect(emitFn).toHaveBeenCalledWith('transcript:final', {
        text: 'I use Docker. I have one year of experience building backend services.',
        isFinal: true,
      });
    });

    it('suppresses duplicate audio.assembled emits within dedupe ttl', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };
      gateway.handleAudioChunk(client, Buffer.from([0x01]));
      const callbacks = mockAudioStreamManager.sendAudioChunk.mock
        .calls[0][2] as {
        onAudioAssembled: (
          sessionId: string,
          questionId: string,
          minioPath: string,
        ) => void;
      };

      callbacks.onAudioAssembled('session-1', '1', 's3://bucket/a.wav');
      callbacks.onAudioAssembled('session-1', '1', 's3://bucket/a.wav');

      const emitCalls = (gateway.server.to as jest.Mock).mock.results
        .map((r) => r.value.emit as jest.Mock)
        .flatMap((emitMock) =>
          emitMock.mock.calls.filter((call) => call[0] === 'audio:assembled'),
        );
      expect(emitCalls).toHaveLength(1);
    });
  });

  describe('sendAudioResponse', () => {
    it('should emit audio:response to user room', () => {
      const audioData = Buffer.from([0x01, 0x02]);

      gateway.sendAudioResponse('user-123', audioData);

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('audio:response', audioData);
    });
  });

  describe('sendTranscriptPartial', () => {
    it('should emit transcript:partial with isFinal=false', () => {
      gateway.sendTranscriptPartial('user-123', 'Hello world');

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('transcript:partial', {
        text: 'Hello world',
        isFinal: false,
      });
    });
  });

  describe('sendTranscriptFinal', () => {
    it('should emit transcript:final with isFinal=true', () => {
      gateway.sendTranscriptFinal('user-123', 'Final text');

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('transcript:final', {
        text: 'Final text',
        isFinal: true,
      });
    });
  });

  describe('sendSessionQuestion', () => {
    it('should emit session:question with correct payload', () => {
      gateway.sendSessionQuestion(
        'user-123',
        'Tell me about yourself',
        'q-001',
        'session-1:T1',
      );

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('session:question', {
        questionText: 'Tell me about yourself',
        questionId: 'q-001',
        turnId: 'session-1:T1',
      });
    });
  });

  describe('sendSessionEvaluation', () => {
    it('should emit session:evaluation with score and feedback', () => {
      gateway.sendSessionEvaluation('user-123', 8.5, 'Great answer!');

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('session:evaluation', {
        score: 8.5,
        feedback: 'Great answer!',
      });
    });
  });

  describe('sendStreamStatus', () => {
    it('should emit stream:status with correct status', () => {
      gateway.sendStreamStatus('user-123', 'buffering');

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('stream:status', {
        status: 'buffering',
      });
    });
  });

  describe('sendStreamDataLoss', () => {
    it('should emit stream:data_loss with dropped bytes', () => {
      gateway.sendStreamDataLoss('user-123', 1024);

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('stream:data_loss', {
        droppedBytes: 1024,
      });
    });
  });

  describe('handleSessionJoin', () => {
    it('should allow authenticated client to join a session room', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      await gateway.handleSessionJoin(client, { sessionId: 'session-abc' });

      expect(client.data.sessionId).toBe('session-abc');
      expect(client.join).toHaveBeenCalledWith('session:session-abc');
    });

    it('should resolve and store the session language preference', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        language_preference: 'vi',
        user_id: 'user-123',
      });

      await gateway.handleSessionJoin(client, { sessionId: 'session-abc' });

      expect(mockSessionQuery.getSession).toHaveBeenCalledWith('session-abc');
      expect(client.data.languagePreference).toBe('vi');
    });

    it('should reject when session lookup fails', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };
      mockSessionQuery.getSession.mockRejectedValueOnce(new Error('not found'));

      await expect(
        gateway.handleSessionJoin(client, { sessionId: 'session-abc' }),
      ).rejects.toThrow('Session not found');
    });

    it('should reject when session belongs to another user', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        language_preference: 'vi',
        user_id: 'other-user',
      });

      await expect(
        gateway.handleSessionJoin(client, { sessionId: 'session-abc' }),
      ).rejects.toThrow('Forbidden');
    });

    it('should reject unauthenticated client', async () => {
      const client = createMockSocket();
      client.data = {};

      await expect(
        gateway.handleSessionJoin(client, { sessionId: 'session-abc' }),
      ).rejects.toThrow('Not authenticated');
    });

    it('should reject missing session ID', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      await expect(
        gateway.handleSessionJoin(client, { sessionId: '' }),
      ).rejects.toThrow('Session ID required');
    });
  });

  describe('handleSessionReady', () => {
    it('should reject ready for another users session', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-abc' };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        user_id: 'other-user',
      });

      await expect(
        gateway.handleSessionReady(client, { sessionId: 'session-abc' }),
      ).rejects.toThrow('Forbidden');
    });

    it('should notify ready when owner', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-abc' };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        user_id: 'user-123',
      });
      grpcClient.callNotifyCandidateEvent.mockResolvedValueOnce(undefined);

      await gateway.handleSessionReady(client, {});

      expect(grpcClient.callNotifyCandidateEvent).toHaveBeenCalledWith({
        sessionId: 'session-abc',
        eventType: 'ready',
      });
    });
  });

  describe('handleSessionJoined', () => {
    it('terminates the client instead of silently accepting an unavailable workflow', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-abc' };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        user_id: 'user-123',
        status: 'interviewing',
      });
      grpcClient.callNotifyCandidateEvent.mockRejectedValueOnce(
        new Error('14 UNAVAILABLE'),
      );

      await expect(
        gateway.handleSessionJoined(client, { sessionId: 'session-abc' }),
      ).resolves.toEqual({
        acknowledged: false,
        error: 'workflow_unavailable',
      });
      expect(client.emit).toHaveBeenCalledWith('session:terminated', {
        sessionId: 'session-abc',
        reason: 'system',
      });
    });
  });

  describe('question delivery acknowledgement', () => {
    it('persists a question before it can be emitted and rejects a Redis failure', async () => {
      mockRedis.eval.mockRejectedValueOnce(new Error('redis unavailable'));

      await expect(
        gateway.cacheSessionQuestion('session-abc', {
          questionText: 'Tell me about a project.',
          questionId: 'q-1',
          turnId: 'session-abc:T1',
          voiceId: 'en',
        }),
      ).rejects.toThrow('redis unavailable');
    });

    it('atomically updates when a newer turn arrives while an earlier question is unacknowledged', async () => {
      mockRedis.eval.mockResolvedValueOnce('replaced');

      await expect(
        gateway.cacheSessionQuestion('session-abc', {
          questionText: 'A later question',
          questionId: 'q-2',
          turnId: 'session-abc:T2',
          voiceId: 'en',
        }),
      ).resolves.toBe('created');
    });

    it('acknowledges the matching pending question idempotently', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-abc' };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        user_id: 'user-123',
      });

      await expect(
        gateway.handleQuestionAcknowledged(client, {
          turnId: 'session-abc:T1',
        }),
      ).resolves.toEqual({ acknowledged: true });
      expect(mockRedis.eval).toHaveBeenCalledWith(
        expect.stringContaining('pending.turnId ~= ARGV[1]'),
        2,
        'interview:pending-question:session-abc',
        'interview:turn-delivered:session-abc:session-abc:T1',
        'session-abc:T1',
        '86400',
      );
    });
  });

  describe('handleDisconnect', () => {
    it('should log disconnection without error', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      expect(() => {
        gateway.handleDisconnect(client);
      }).not.toThrow();
    });

    it('defers local audio cleanup when the final session socket disconnects', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };

      gateway.handleDisconnect(client);

      expect(mockAudioStreamManager.endStream).not.toHaveBeenCalled();
    });

    it('should not schedule cleanup when client has no session', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      gateway.handleDisconnect(client);

      expect(mockAudioStreamManager.endStream).not.toHaveBeenCalled();
    });

    it('keeps session state when an older socket disconnects after a reconnect', () => {
      const audioIngress = (gateway as any).audioIngress as AudioIngressService;
      const tts = (gateway as any).tts as TtsPlaybackService;
      const deferCleanup = jest.spyOn(audioIngress, 'deferSessionCleanup');
      const clearTts = jest.spyOn(tts, 'clearSession');
      const oldSocket = createMockSocket({ id: 'socket-old' } as any);
      oldSocket.data = { userId: 'user-123', sessionId: 'session-1' };
      const newSocket = createMockSocket({ id: 'socket-new' } as any);
      newSocket.data = { userId: 'user-123', sessionId: 'session-1' };
      // Namespace.sockets still holds the live reconnected socket.
      (gateway.server.sockets as Map<string, Socket>).set(
        newSocket.id,
        newSocket,
      );

      gateway.handleDisconnect(oldSocket);

      expect(deferCleanup).not.toHaveBeenCalled();
      expect(clearTts).not.toHaveBeenCalled();
    });

    it('cleans up when the last local socket of the session disconnects', () => {
      const audioIngress = (gateway as any).audioIngress as AudioIngressService;
      const deferCleanup = jest.spyOn(audioIngress, 'deferSessionCleanup');
      const socket = createMockSocket({ id: 'socket-only' } as any);
      socket.data = { userId: 'user-123', sessionId: 'session-1' };
      (gateway.server.sockets as Map<string, Socket>).set(socket.id, socket);
      const otherSession = createMockSocket({ id: 'socket-other' } as any);
      otherSession.data = { userId: 'user-9', sessionId: 'session-9' };
      (gateway.server.sockets as Map<string, Socket>).set(
        otherSession.id,
        otherSession,
      );

      gateway.handleDisconnect(socket);

      expect(deferCleanup).toHaveBeenCalledWith('session-1');
    });
  });

  describe('media clock events (IDOR)', () => {
    const joinedClient = () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };
      return client;
    };

    it('rejects recording_clock for a session the socket did not join', () => {
      const tts = (gateway as any).tts as TtsPlaybackService;
      const recordClock = jest.spyOn(tts, 'recordClock');

      expect(() =>
        gateway.handleRecordingClock(joinedClient(), {
          sessionId: 'victim-session',
          elapsedMs: 1000,
        }),
      ).toThrow('Forbidden');
      expect(recordClock).not.toHaveBeenCalled();
    });

    it('rejects recording_clock before session:join', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };
      const tts = (gateway as any).tts as TtsPlaybackService;
      const recordClock = jest.spyOn(tts, 'recordClock');

      expect(() =>
        gateway.handleRecordingClock(client, {
          sessionId: 'victim-session',
          elapsedMs: 1000,
        }),
      ).toThrow('Must join a session first');
      expect(recordClock).not.toHaveBeenCalled();
    });

    it('records the clock for the joined session (sessionId optional)', () => {
      const tts = (gateway as any).tts as TtsPlaybackService;
      const recordClock = jest
        .spyOn(tts, 'recordClock')
        .mockImplementation(() => undefined);

      gateway.handleRecordingClock(joinedClient(), { elapsedMs: 1500.7 });
      gateway.handleRecordingClock(joinedClient(), {
        sessionId: 'session-1',
        elapsedMs: 10,
      });

      expect(recordClock).toHaveBeenNthCalledWith(1, 'session-1', 1500);
      expect(recordClock).toHaveBeenNthCalledWith(2, 'session-1', 10);
    });

    it('rejects tts_playhead for another session', () => {
      const tts = (gateway as any).tts as TtsPlaybackService;
      const applyPlayhead = jest.spyOn(tts, 'applyPlayhead');

      expect(() =>
        gateway.handleTtsPlayhead(joinedClient(), {
          sessionId: 'victim-session',
          questionId: 'q-1',
          elapsedMs: 5,
        }),
      ).toThrow('Forbidden');
      expect(applyPlayhead).not.toHaveBeenCalled();
    });

    it('applies tts_playhead to the joined session', () => {
      const tts = (gateway as any).tts as TtsPlaybackService;
      const applyPlayhead = jest
        .spyOn(tts, 'applyPlayhead')
        .mockImplementation(() => undefined);

      gateway.handleTtsPlayhead(joinedClient(), {
        questionId: ' q-1 ',
        elapsedMs: 5,
      });

      expect(applyPlayhead).toHaveBeenCalledWith('session-1', 'q-1', 5);
    });
  });

  describe('requestTTS', () => {
    it('should call generateTTS on AudioStreamManager with correct params', () => {
      gateway.requestTTS(
        'user-123',
        'session-1',
        'Tell me about yourself',
        'en-female',
      );

      expect(mockAudioStreamManager.generateTTS).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'Tell me about yourself',
          voiceId: 'en-female',
          sessionId: 'session-1',
          questionId: '',
          ttsStartMs: expect.any(Number),
        }),
        expect.objectContaining({
          onTTSAudio: expect.any(Function),
          onError: expect.any(Function),
          onEnd: expect.any(Function),
        }),
      );
    });

    it('should pass questionId through to generateTTS', () => {
      gateway.requestTTS(
        'user-123',
        'session-1',
        'Goodbye',
        'en',
        'session-1-closing',
      );

      expect(mockAudioStreamManager.generateTTS).toHaveBeenCalledWith(
        expect.objectContaining({
          questionId: 'session-1-closing',
        }),
        expect.any(Object),
      );
    });

    it('should use default voiceId when not specified', () => {
      gateway.requestTTS('user-123', 'session-1', 'Hello');

      expect(mockAudioStreamManager.generateTTS).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'Hello',
          voiceId: 'default',
          sessionId: 'session-1',
        }),
        expect.any(Object),
      );
    });

    it('should forward TTS audio to client via audio:response event', () => {
      gateway.requestTTS('user-123', 'session-1', 'Hello');

      // Get the callbacks passed to generateTTS
      const ttsCallbacks = mockAudioStreamManager.generateTTS.mock.calls[0][1];
      const audioData = Buffer.from([0x10, 0x20]);
      ttsCallbacks.onTTSAudio(audioData);

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
      const emitFn = (gateway.server.to as jest.Mock).mock.results[0].value
        .emit;
      expect(emitFn).toHaveBeenCalledWith('audio:response', audioData);
    });
  });

  describe('replayPendingQuestion', () => {
    const emittedEvents = (): string[] => {
      const toMock = gateway.server.to as jest.Mock;
      return toMock.mock.results.flatMap((r) =>
        (r.value.emit as jest.Mock).mock.calls.map((c) => c[0]),
      );
    };

    it('re-runs the concluding handshake for a cached closing turn instead of re-asking', async () => {
      await gateway.cacheSessionQuestion('session-1', {
        questionText: 'Thank you for your time. Goodbye!',
        questionId: 'hr-q-1-closing',
        turnId: 'session-1:T9',
        topic: 'closing',
        voiceId: 'en',
      });

      gateway.replayPendingQuestion('user-123', 'session-1');

      const events = emittedEvents();
      expect(events).toContain('session:concluding');
      expect(events).not.toContain('session:question');
      expect(mockAudioStreamManager.generateTTS).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: 'hr-q-1-closing' }),
        expect.any(Object),
      );

      // Cancel the concluding fallback timer so it does not leak into other tests.
      gateway.sendSessionComplete('user-123', 'session-1');
    });

    it('detects a closing turn from the questionId suffix even without a topic', async () => {
      await gateway.cacheSessionQuestion('session-1', {
        questionText: 'That is all for today.',
        questionId: 'hr-q-3-closing',
        turnId: 'session-1:T10',
        voiceId: 'en',
      });

      gateway.replayPendingQuestion('user-123', 'session-1');

      const events = emittedEvents();
      expect(events).toContain('session:concluding');
      expect(events).not.toContain('session:question');

      gateway.sendSessionComplete('user-123', 'session-1');
    });

    it('replays a normal pending question as an answerable turn', async () => {
      await gateway.cacheSessionQuestion('session-1', {
        questionText: 'Tell me about a hard bug you fixed.',
        questionId: 'hr-q-2',
        turnId: 'session-1:T8',
        topic: 'technical',
        voiceId: 'en',
      });

      gateway.replayPendingQuestion('user-123', 'session-1');

      const events = emittedEvents();
      expect(events).toContain('session:question');
      expect(events).not.toContain('session:concluding');
    });
  });

  describe('handleTtsPlaybackFinished', () => {
    it('rotates listening stream onto the spoken questionId', async () => {
      const client = createMockSocket();
      client.data = {
        userId: 'user-123',
        sessionId: 'session-1',
        languagePreference: 'en',
      };
      mockSessionQuery.getSession.mockResolvedValueOnce({
        language_preference: 'en',
        user_id: 'user-123',
      });

      await gateway.handleTtsPlaybackFinished(client, {
        sessionId: 'session-1',
        questionId: 'hr-q-1',
        turnId: 'session-1:T2',
      });

      expect(mockAudioStreamManager.rotateListeningStream).toHaveBeenCalledWith(
        'session-1',
        'hr-q-1',
        expect.any(Object),
        'en',
        undefined,
        'session-1:T2',
      );
    });

    it('skips rotate for greeting and closing turns', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };
      mockSessionQuery.getSession.mockResolvedValue({
        language_preference: 'en',
        user_id: 'user-123',
      });

      await gateway.handleTtsPlaybackFinished(client, {
        sessionId: 'session-1',
        questionId: 'greeting',
      });
      await gateway.handleTtsPlaybackFinished(client, {
        sessionId: 'session-1',
        questionId: 'session-1-closing',
      });

      expect(
        mockAudioStreamManager.rotateListeningStream,
      ).not.toHaveBeenCalled();
    });
  });

  describe('handleFlowControlSignal', () => {
    it('should notify client of buffering status on WAIT signal', () => {
      // First, set up the flow controller by sending an audio chunk
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };
      const audioData = Buffer.from([0x01]);
      gateway.handleAudioChunk(client, audioData);

      // Set up server rooms so getSessionUserId can find the user
      const sessionRoom = new Map();
      sessionRoom.set('session:session-1', new Set(['socket-1']));
      const mockSocket = { data: { userId: 'user-123' } } as unknown as Socket;
      gateway.server.adapter.rooms = sessionRoom;
      (gateway.server.sockets as Map<string, Socket>).set(
        'socket-1',
        mockSocket,
      );

      gateway.handleFlowControlSignal('session-1', FlowState.WAIT);

      expect(gateway.server.to).toHaveBeenCalledWith('user:user-123');
    });
  });
});
