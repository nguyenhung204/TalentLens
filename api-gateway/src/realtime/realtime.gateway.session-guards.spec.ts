import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { RealtimeGateway } from './realtime.gateway';
import { AudioIngressService } from './audio-ingress.service';
import { TtsPlaybackService } from './tts-playback.service';
import {
  buildRealtimeGateway,
  createMockSocket,
  createRealtimeGatewayMocks,
  emittedCalls,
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

/** Session-scoping guards: reconnects, IDOR, closing handshake, no_answer. */
describe('RealtimeGateway session guards', () => {
  let mocks: ReturnType<typeof createRealtimeGatewayMocks>;
  let gateway: RealtimeGateway;
  let audioIngress: AudioIngressService;
  let tts: TtsPlaybackService;

  const joinedClient = (id = 'test-socket-id'): Socket => {
    const socket = createMockSocket({ id } as Partial<Socket>);
    socket.data = { userId: 'user-123', sessionId: 'session-1' };
    return socket;
  };
  const localSockets = () => gateway.server.sockets as Map<string, Socket>;

  beforeEach(async () => {
    mocks = createRealtimeGatewayMocks();
    ({ gateway, audioIngress, tts } = await buildRealtimeGateway(mocks));
  });

  afterEach(() => {
    gateway.getFlowController('session-1')?.dispose();
    jest.restoreAllMocks();
  });

  describe('handleDisconnect with a reconnected socket', () => {
    it('keeps session state when an older socket disconnects after a reconnect', () => {
      const deferCleanup = jest.spyOn(audioIngress, 'deferSessionCleanup');
      const clearTts = jest.spyOn(tts, 'clearSession');
      const newSocket = joinedClient('socket-new');
      // Namespace.sockets still holds the live reconnected socket.
      localSockets().set(newSocket.id, newSocket);

      gateway.handleDisconnect(joinedClient('socket-old'));

      expect(deferCleanup).not.toHaveBeenCalled();
      expect(clearTts).not.toHaveBeenCalled();
    });

    it('cleans up when the last local socket of the session disconnects', () => {
      const deferCleanup = jest.spyOn(audioIngress, 'deferSessionCleanup');
      const socket = joinedClient('socket-only');
      const otherSession = createMockSocket({
        id: 'socket-other',
      } as Partial<Socket>);
      otherSession.data = { userId: 'user-9', sessionId: 'session-9' };
      localSockets().set(socket.id, socket);
      localSockets().set(otherSession.id, otherSession);

      gateway.handleDisconnect(socket);

      expect(deferCleanup).toHaveBeenCalledWith('session-1');
    });
  });

  describe('session:join with a revoked token (job 006, AC1.10)', () => {
    it('emits auth:expired, disconnects, throws Session revoked and never joins the room', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', tokenIssuedAtMs: 1 };
      mocks.revocation.isRevoked.mockResolvedValue(true);
      const roomJoin = jest.spyOn(
        (gateway as unknown as { rooms: { join: () => unknown } }).rooms,
        'join',
      );

      await expect(
        gateway.handleSessionJoin(client, { sessionId: 'session-1' }),
      ).rejects.toThrow(new WsException('Session revoked'));

      expect(client.emit).toHaveBeenCalledWith('auth:expired', {
        reason: 'token_expired',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(roomJoin).not.toHaveBeenCalled();
      expect(client.join).not.toHaveBeenCalled();
      expect(mocks.revocation.isRevoked).toHaveBeenCalledWith(
        expect.objectContaining({ sub: 'user-123', iat_ms: 1 }),
      );
    });

    it('a live token still joins', async () => {
      const client = createMockSocket();
      client.data = { userId: 'user-123', tokenIssuedAtMs: 1 };
      await gateway.handleSessionJoin(client, { sessionId: 'session-1' });
      expect(client.join).toHaveBeenCalledWith('session:session-1');
    });
  });

  describe('media clock events (IDOR)', () => {
    it('rejects recording_clock for a session the socket did not join', () => {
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

  describe('closing handshake', () => {
    const terminatedPayloads = () =>
      emittedCalls(gateway)
        .filter((call) => call[0] === 'session:terminated')
        .map((call) => call[1]);

    const beginClosing = () =>
      gateway.beginSessionConcluding(
        'user-123',
        'session-1',
        'Thank you',
        5000,
        'en',
        'session-1-closing',
      );

    it('finalizes only on playback_finished of the closing turn', async () => {
      mocks.sessionQuery.getSession.mockResolvedValue({
        language_preference: 'en',
        user_id: 'user-123',
      });
      beginClosing();

      // Late finish of the previous question's TTS must not cut the goodbye.
      await gateway.handleTtsPlaybackFinished(joinedClient(), {
        sessionId: 'session-1',
        questionId: 'hr-q-3',
        turnId: 'session-1:T3',
      });
      expect(terminatedPayloads()).toEqual([]);
      expect(mocks.audioStreams.rotateListeningStream).not.toHaveBeenCalled();

      await gateway.handleTtsPlaybackFinished(joinedClient(), {
        sessionId: 'session-1',
        questionId: 'session-1-closing',
      });
      expect(terminatedPayloads()).toEqual([
        { sessionId: 'session-1', reason: 'handshake' },
      ]);
    });

    it('tells the client which closing turn to echo', () => {
      beginClosing();

      expect(emittedCalls(gateway)).toContainEqual([
        'session:concluding',
        expect.objectContaining({ questionId: 'session-1-closing' }),
      ]);
    });
  });

  describe('handleSessionNoAnswer', () => {
    const noAnswer = { questionId: 'hr-q-2', turnId: 'session-1:T2' };

    beforeEach(async () => {
      mocks.sessionQuery.getSession.mockResolvedValue({
        status: 'interviewing',
        user_id: 'user-123',
      });
      // The workflow issued T2 to this session.
      await gateway.cacheSessionQuestion('session-1', {
        questionText: 'Q2',
        questionId: 'hr-q-2',
        turnId: 'session-1:T2',
        voiceId: 'en',
      });
    });

    it('submits once and dedupes a repeated signal for the same turn', async () => {
      await gateway.handleSessionNoAnswer(joinedClient(), noAnswer);
      await gateway.handleSessionNoAnswer(joinedClient(), noAnswer);

      expect(mocks.grpc.callSubmitAnswer).toHaveBeenCalledTimes(1);
      expect(mocks.grpc.callSubmitAnswer).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session-1',
          questionId: 'hr-q-2',
          turnId: 'session-1:T2',
          submissionId: 'no-answer:session-1:T2',
        }),
      );
    });

    it('lets the client retry after a gRPC failure (claim rolled back)', async () => {
      mocks.grpc.callSubmitAnswer.mockRejectedValueOnce(
        new Error('UNAVAILABLE'),
      );

      await gateway.handleSessionNoAnswer(joinedClient(), noAnswer);
      await gateway.handleSessionNoAnswer(joinedClient(), noAnswer);

      expect(mocks.grpc.callSubmitAnswer).toHaveBeenCalledTimes(2);
    });

    it('does not claim the turn when the ownership check fails', async () => {
      mocks.sessionQuery.getSession.mockResolvedValueOnce({
        status: 'interviewing',
        user_id: 'someone-else',
      });

      await expect(
        gateway.handleSessionNoAnswer(joinedClient(), noAnswer),
      ).rejects.toThrow('Forbidden');
      await gateway.handleSessionNoAnswer(joinedClient(), noAnswer);

      expect(mocks.grpc.callSubmitAnswer).toHaveBeenCalledTimes(1);
    });

    it('ignores turn ids the workflow never issued', async () => {
      await gateway.handleSessionNoAnswer(joinedClient(), {
        questionId: 'hr-q-2',
        turnId: 'session-1:T999',
      });

      expect(mocks.grpc.callSubmitAnswer).not.toHaveBeenCalled();
      expect(mocks.redis.get).toHaveBeenCalledWith(
        'interview:turn-delivered:session-1:session-1:T999',
      );
    });
  });
});
