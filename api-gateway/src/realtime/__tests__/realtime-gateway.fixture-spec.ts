import { Test } from '@nestjs/testing';
import { Namespace, Socket } from 'socket.io';
import { RealtimeGateway } from '../realtime.gateway';
import { JwtService } from '../../auth/jwt.service';
import { TokenRevocationService } from '../../auth/token-revocation.service';
import { SessionQueryService } from '../../interviews/session-query.service';
import { SttHotwordsService } from '../../interviews/stt-hotwords.service';
import { GrpcClientService } from '../../grpc-client/grpc-client.service';
import { AudioStreamManager } from '../audio-stream-manager';
import { PendingQuestionStore } from '../pending-question.store';
import { RealtimeEventEmitter } from '../realtime-event-emitter.service';
import { RealtimeConnectionService } from '../realtime-connection.service';
import { TtsPlaybackService } from '../tts-playback.service';
import { InterviewRoomService } from '../interview-room.service';
import { AudioIngressService } from '../audio-ingress.service';
import { InterviewRealtimeLifecycleService } from '../interview-realtime-lifecycle.service';
import { REDIS_CLIENT } from '../../common/redis';
import { SessionActivityTracker } from '../session-activity-tracker';

/**
 * Shared RealtimeGateway test wiring: real realtime services, mocked edges
 * (JWT, gRPC, session queries, Redis, audio streams). Specs using it must
 * still `jest.mock` the generated gRPC modules (hoisting is per file).
 *
 * File name ends in `-spec.ts`: excluded from the production build
 * (`**\/*spec.ts`) yet not collected as a suite (jest wants `.spec.ts`).
 */
export function createRealtimeGatewayMocks() {
  return {
    jwt: { verify: jest.fn() },
    revocation: { isRevoked: jest.fn().mockResolvedValue(false) },
    audioStreams: {
      getOrCreateStream: jest.fn(),
      sendAudioChunk: jest.fn(),
      endStream: jest.fn(),
      rotateListeningStream: jest.fn(),
      generateTTS: jest.fn(),
      cancelTTS: jest.fn(),
      hasActiveStream: jest.fn(),
      destroyAll: jest.fn(),
      setSessionAudioFormat: jest.fn(),
    },
    sessionQuery: {
      getSession: jest.fn().mockResolvedValue({
        language_preference: 'vi',
        user_id: 'user-123',
      }),
      updateTtsPlayhead: jest.fn().mockResolvedValue(1),
    },
    hotwords: {
      getSttHotwordsForSession: jest.fn().mockResolvedValue([]),
    },
    redis: {
      set: jest.fn().mockResolvedValue('OK'),
      get: jest.fn().mockResolvedValue(null),
      del: jest.fn().mockResolvedValue(1),
      eval: jest.fn().mockResolvedValue('created'),
    },
    activity: { touch: jest.fn(), touchInput: jest.fn(), release: jest.fn() },
    grpc: {
      callNotifyCandidateEvent: jest
        .fn()
        .mockResolvedValue({ acknowledged: true }),
      callSubmitAnswer: jest.fn().mockResolvedValue({}),
    },
  };
}

export type RealtimeGatewayMocks = ReturnType<
  typeof createRealtimeGatewayMocks
>;

export function createMockSocket(overrides: Partial<Socket> = {}): Socket {
  return {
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
}

/**
 * The gateway uses namespace '/interview', so Nest injects a Namespace:
 * `sockets` is the Map<id, Socket> itself and `adapter` is an object.
 */
export function createMockNamespace(): Namespace {
  const toResult = { emit: jest.fn() };
  return {
    to: jest.fn().mockReturnValue(toResult),
    adapter: { rooms: new Map() },
    sockets: new Map<string, Socket>(),
  } as unknown as Namespace;
}

export type HandshakeMiddleware = (
  socket: Socket,
  next: (err?: Error) => void,
) => void;

export async function buildRealtimeGateway(mocks: RealtimeGatewayMocks) {
  const module = await Test.createTestingModule({
    providers: [
      RealtimeGateway,
      RealtimeEventEmitter,
      RealtimeConnectionService,
      TtsPlaybackService,
      InterviewRoomService,
      AudioIngressService,
      InterviewRealtimeLifecycleService,
      PendingQuestionStore,
      { provide: JwtService, useValue: mocks.jwt },
      { provide: TokenRevocationService, useValue: mocks.revocation },
      { provide: AudioStreamManager, useValue: mocks.audioStreams },
      { provide: SessionQueryService, useValue: mocks.sessionQuery },
      { provide: SttHotwordsService, useValue: mocks.hotwords },
      { provide: REDIS_CLIENT, useValue: mocks.redis },
      { provide: GrpcClientService, useValue: mocks.grpc },
      { provide: SessionActivityTracker, useValue: mocks.activity },
    ],
  }).compile();

  const gateway = module.get(RealtimeGateway);
  gateway.server = createMockNamespace();
  let middleware!: HandshakeMiddleware;
  gateway.afterInit({
    use: (fn: HandshakeMiddleware) => (middleware = fn),
  } as never);
  /** Mirrors socket.io: the handshake middleware finishes, then `connection`. */
  const connect = async (client: Socket): Promise<void> => {
    await new Promise<void>((resolve) => middleware(client, () => resolve()));
    gateway.handleConnection(client);
  };
  return {
    module,
    gateway,
    middleware: () => middleware,
    connect,
    audioIngress: module.get(AudioIngressService),
    tts: module.get(TtsPlaybackService),
  };
}

/** Event names emitted through `server.to(room).emit(...)`. */
export function emittedCalls(gateway: RealtimeGateway): unknown[][] {
  const emit = (gateway.server.to as jest.Mock).mock.results[0]?.value?.emit as
    | jest.Mock
    | undefined;
  return emit?.mock.calls ?? [];
}
