import { RealtimeGateway } from './realtime.gateway';
import { FlowState } from './audio-flow-controller';
import { Socket } from 'socket.io';
import {
  buildRealtimeGateway,
  createMockSocket,
  createRealtimeGatewayMocks,
} from './__tests__/realtime-gateway.fixture-spec';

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
  let connect: (client: Socket) => Promise<void>;
  const mocks = createRealtimeGatewayMocks();
  const {
    jwt: mockJwtService,
    audioStreams: mockAudioStreamManager,
    sessionQuery: mockSessionQuery,
    redis: mockRedis,
    grpc: grpcClient,
  } = mocks;

  beforeEach(async () => {
    ({ gateway, connect } = await buildRealtimeGateway(mocks));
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
    it('should authenticate client with the httpOnly access_token cookie', async () => {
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
      await connect(client);
      expect(mockJwtService.verify).toHaveBeenCalledWith('cookie-token');
      expect(client.data.userId).toBe('user-cookie');
      expect(client.join).toHaveBeenCalledWith('user:user-cookie');
    });
    it('should prefer the cookie over an auth-field token', async () => {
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
      await connect(client);
      expect(mockJwtService.verify).toHaveBeenCalledWith('cookie-token');
    });
    it('should ignore the refresh cookie when authenticating', async () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: {},
          headers: { cookie: 'refresh_token=refresh-only' },
        } as any,
      });
      await connect(client);
      expect(mockJwtService.verify).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalled();
    });
    it('should authenticate client with token from auth field', async () => {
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

      await connect(client);

      expect(mockJwtService.verify).toHaveBeenCalledWith('valid-token');
      expect(client.data.userId).toBe('user-123');
      expect(client.join).toHaveBeenCalledWith('user:user-123');
      expect(client.emit).toHaveBeenCalledWith('stream:status', {
        status: 'connected',
      });
    });

    it('should reject token supplied only in a query parameter', async () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: { token: 'query-token' },
          headers: {},
        } as any,
      });

      await connect(client);

      expect(mockJwtService.verify).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('should authenticate client with token from Authorization header', async () => {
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

      await connect(client);

      expect(mockJwtService.verify).toHaveBeenCalledWith('header-token');
      expect(client.data.userId).toBe('user-789');
    });

    it('should disconnect client with no token', async () => {
      const client = createMockSocket({
        handshake: {
          auth: {},
          query: {},
          headers: {},
        } as any,
      });

      await connect(client);

      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Authentication required',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('should disconnect client with invalid token', async () => {
      const client = createMockSocket({
        handshake: {
          auth: { token: 'invalid-token' },
          query: {},
          headers: {},
        } as any,
      });

      mockJwtService.verify.mockReturnValue(null);

      await connect(client);

      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Invalid or expired token',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });

  describe('handshake revocation (job 006, AC1.9)', () => {
    const tokenClient = () =>
      createMockSocket({
        handshake: { auth: { token: 'tok' }, query: {}, headers: {} } as any,
      });

    beforeEach(() => {
      mockJwtService.verify.mockReturnValue({
        sub: 'user-123',
        email: 'test@example.com',
        roles: ['candidate'],
        iat_ms: 1,
      });
    });
    afterEach(() => mocks.revocation.isRevoked.mockResolvedValue(false));

    it('rejects a revoked token: error emitted, socket dropped, no room', async () => {
      mocks.revocation.isRevoked.mockResolvedValue(true);
      const client = tokenClient();
      await connect(client);
      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Session revoked',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('settles the verdict before CONNECT: next waits for the Redis lookup', async () => {
      let release!: (revoked: boolean) => void;
      mocks.revocation.isRevoked.mockReturnValueOnce(
        new Promise<boolean>((resolve) => (release = resolve)),
      );
      const fresh = await buildRealtimeGateway(mocks);
      const client = tokenClient();
      const next = jest.fn();
      fresh.middleware()(client, next);
      await Promise.resolve();
      expect(next).not.toHaveBeenCalled();
      release(false);
      await new Promise((resolve) => setImmediate(resolve));
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
      fresh.gateway.handleConnection(client);
      expect(client.join).toHaveBeenCalledWith('user:user-123');
    });

    it('rejects a socket that skipped the handshake middleware', () => {
      const client = tokenClient();
      gateway.handleConnection(client);
      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Connection failed',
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

    it('records candidate activity for the abandoned-session reaper', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };

      gateway.handleAudioChunk(client, Buffer.from([0x01, 0x02]));

      expect(mocks.activity.touch).toHaveBeenCalledWith('session-1');
    });

    it('counts the room heartbeat as candidate input (audio chunks do not)', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };

      gateway.handleAudioChunk(client, Buffer.from([0x01, 0x02]));
      expect(mocks.activity.touchInput).not.toHaveBeenCalled();

      gateway.handleSessionInput(client);
      expect(mocks.activity.touchInput).toHaveBeenCalledWith('session-1');
    });

    it('rejects the input heartbeat from an unauthenticated socket', () => {
      const client = createMockSocket();
      client.data = {};
      expect(() => gateway.handleSessionInput(client)).toThrow();
      expect(mocks.activity.touchInput).not.toHaveBeenCalled();
    });

    it('releases activity tracking when the last socket of a session leaves', () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', sessionId: 'session-1' };

      gateway.handleDisconnect(client);

      expect(mocks.activity.release).toHaveBeenCalledWith('session-1');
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

    it('extends the socket lifetime only after the join succeeds', async () => {
      const extend = jest.spyOn(
        (gateway as any).connections,
        'extendForLiveSession',
      );
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      await gateway.handleSessionJoin(client, { sessionId: 'session-abc' });
      expect(extend).toHaveBeenCalledWith(client);

      extend.mockClear();
      // Another user's session: the ownership check fails, nothing extends.
      mockSessionQuery.getSession.mockResolvedValueOnce({
        user_id: 'someone-else',
      });
      const intruder = createMockSocket();
      intruder.data = { userId: 'user-123' };
      await expect(
        gateway.handleSessionJoin(intruder, { sessionId: 'session-abc' }),
      ).rejects.toThrow();
      expect(extend).not.toHaveBeenCalled();
      extend.mockRestore();
    });

    it('forwards a declared PCM uplink format to the audio streams (P1)', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      await gateway.handleSessionJoin(client, {
        sessionId: 'session-abc',
        audioFormat: 'pcm_s16le_16k',
      });

      expect(client.data.audioFormat).toBe('pcm_s16le_16k');
      expect(mocks.audioStreams.setSessionAudioFormat).toHaveBeenCalledWith(
        'session-abc',
        'pcm_s16le_16k',
      );
    });

    it('rejects an audioFormat outside the enum before joining', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      await expect(
        gateway.handleSessionJoin(client, {
          sessionId: 'session-abc',
          audioFormat: 'mp3',
        }),
      ).rejects.toThrow('Invalid audioFormat');
      expect(client.join).not.toHaveBeenCalled();
    });

    it('keeps legacy auto-detection when no audioFormat is declared', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123' };

      await gateway.handleSessionJoin(client, { sessionId: 'session-abc' });

      expect(mocks.audioStreams.setSessionAudioFormat).toHaveBeenCalledWith(
        'session-abc',
        undefined,
      );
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
        3,
        'interview:pending-question:session-abc',
        'interview:turn-delivered:session-abc:session-abc:T1',
        'interview:last-delivered:session-abc',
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
