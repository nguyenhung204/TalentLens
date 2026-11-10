import { Logger } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { JwtService } from '../auth/jwt.service';
import { TokenRevocationService } from '../auth/token-revocation.service';
import {
  AUTH_EXPIRED_EVENT,
  HANDSHAKE_REVOCATION_TIMEOUT_MS,
  LIVE_SESSION_SOCKET_MAX_MS,
  RealtimeConnectionService,
} from './realtime-connection.service';

describe('RealtimeConnectionService token expiry', () => {
  const NOW_MS = 1_800_000_000_000;
  const verify = jest.fn();
  const service = new RealtimeConnectionService(
    { verify } as unknown as JwtService,
    { isRevoked: jest.fn().mockResolvedValue(false) } as never,
  );
  /** Handshake middleware, then `connection` (as socket.io runs them). */
  const connect = async (client: Socket) => {
    await service.resolveHandshake(client);
    service.connect(client);
  };

  const socket = (): Socket =>
    ({
      id: 'socket-1',
      data: {},
      handshake: { auth: { token: 'access' }, headers: {} },
      join: jest.fn(),
      emit: jest.fn(),
      disconnect: jest.fn(),
    }) as unknown as Socket;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW_MS });
    verify.mockReturnValue({
      sub: 'user-1',
      email: 'a@b.c',
      roles: ['candidate'],
      exp: NOW_MS / 1000 + 900,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('emits auth:expired and disconnects when the access token expires', async () => {
    const client = socket();
    await connect(client);
    expect(client.data.tokenExp).toBe(NOW_MS / 1000 + 900);

    jest.advanceTimersByTime(899_000);
    expect(client.disconnect).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1_000);
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('clears the expiry timer when the socket disconnects first', async () => {
    const client = socket();
    await connect(client);
    service.disconnect(client);

    jest.advanceTimersByTime(900_000);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('rejects session:join with an expired token', async () => {
    const client = socket();
    await connect(client);
    service.disconnect(client); // simulate a timer that has not fired yet
    jest.setSystemTime(NOW_MS + 901_000);

    expect(() => service.assertTokenActive(client)).toThrow('Token expired');
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('accepts session:join while the token is valid', async () => {
    const client = socket();
    await connect(client);

    expect(() => service.assertTokenActive(client)).not.toThrow();
    service.disconnect(client);
  });

  it('keeps a socket that joined a live session past token expiry', async () => {
    const client = socket();
    await connect(client);
    service.extendForLiveSession(client);

    jest.advanceTimersByTime(900_000);
    expect(client.disconnect).not.toHaveBeenCalled();

    jest.advanceTimersByTime(LIVE_SESSION_SOCKET_MAX_MS - 900_000);
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('still rejects a new session:join once the token itself expired', async () => {
    const client = socket();
    await connect(client);
    service.extendForLiveSession(client);
    jest.setSystemTime(NOW_MS + 901_000);

    expect(() => service.assertTokenActive(client)).toThrow('Token expired');
  });

  it('never shortens a token that outlives the live window', async () => {
    const longExp = NOW_MS / 1000 + 3600;
    verify.mockReturnValue({ sub: 'user-1', roles: [], exp: longExp });
    const client = socket();
    await connect(client);
    service.extendForLiveSession(client);

    jest.advanceTimersByTime(LIVE_SESSION_SOCKET_MAX_MS);
    expect(client.disconnect).not.toHaveBeenCalled();
    jest.advanceTimersByTime(3600_000 - LIVE_SESSION_SOCKET_MAX_MS);
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });
});

describe('RealtimeConnectionService session revocation (job 006, B5d)', () => {
  const USER = '44444444-4444-4444-8444-444444444444';
  const REDIS_NOW_MS = 1_800_000_000_000;

  function setup(isRevoked: jest.Mock = jest.fn().mockResolvedValue(false)) {
    const verify = jest.fn(() => ({
      sub: USER,
      email: 'c@corp.vn',
      roles: ['candidate'],
      iat_ms: REDIS_NOW_MS - 1_000,
      exp: Math.floor(REDIS_NOW_MS / 1000) + 900,
    }));
    const service = new RealtimeConnectionService(
      { verify } as unknown as JwtService,
      { isRevoked } as unknown as TokenRevocationService,
    );
    const client = {
      id: 'sock-1',
      data: {} as Record<string, unknown>,
      handshake: { auth: { token: 'tok' }, headers: {} },
      join: jest.fn(),
      emit: jest.fn(),
      disconnect: jest.fn(),
    } as unknown as Socket;
    return { service, client, isRevoked };
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a revoked token gets the verdict "Session revoked" and connect rejects it (AC1.9)', async () => {
    const { service, client } = setup(jest.fn().mockResolvedValue(true));
    await service.resolveHandshake(client);
    expect(client.data.handshake).toEqual({ error: 'Session revoked' });
    service.connect(client);
    expect(client.emit).toHaveBeenCalledWith('error', {
      message: 'Session revoked',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('a live token connects and keeps its ms issue time for later checks', async () => {
    const { service, client } = setup();
    await service.resolveHandshake(client);
    service.connect(client);
    expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
    expect(client.data.tokenIssuedAtMs).toBe(REDIS_NOW_MS - 1_000);
    service.disconnect(client);
  });

  it('no verdict (middleware skipped) is rejected', () => {
    const { service, client } = setup();
    service.connect(client);
    expect(client.emit).toHaveBeenCalledWith('error', {
      message: 'Connection failed',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('an unexpected error yields a "Connection failed" verdict, never a rejection', async () => {
    const { service, client } = setup(
      jest.fn().mockRejectedValue(new Error('boom')),
    );
    await expect(service.resolveHandshake(client)).resolves.toBeUndefined();
    expect(client.data.handshake).toEqual({ error: 'Connection failed' });
  });

  it('Redis GET hangs (no error): the handshake gives up at the deadline and fails open (R2)', async () => {
    jest.useFakeTimers();
    try {
      const revocation = new TokenRevocationService(
        { get: jest.fn(() => new Promise(() => undefined)) } as never,
        { accessTtlSeconds: 900 } as never,
        { revokeAll: jest.fn() } as never,
      );
      const { client } = setup();
      const service = new RealtimeConnectionService(
        {
          verify: () => ({ sub: USER, email: 'c@corp.vn', roles: [], iat_ms: 1 }),
        } as unknown as JwtService,
        revocation,
      );
      let done = false;
      const pending = service.resolveHandshake(client).then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(HANDSHAKE_REVOCATION_TIMEOUT_MS - 1);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await pending;
      expect(client.data.handshake).toEqual(
        expect.objectContaining({ sub: USER }),
      );
      service.connect(client);
      expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
      service.disconnect(client);
    } finally {
      jest.useRealTimers();
    }
  });

  it('deadline is literally 2000 ms (pinned, not via the constant) (R2 tester)', async () => {
    expect(HANDSHAKE_REVOCATION_TIMEOUT_MS).toBe(2000);
    jest.useFakeTimers();
    try {
      const revocation = new TokenRevocationService(
        { get: jest.fn(() => new Promise(() => undefined)) } as never,
        { accessTtlSeconds: 900 } as never,
        { revokeAll: jest.fn() } as never,
      );
      const { client } = setup();
      const service = new RealtimeConnectionService(
        {
          verify: () => ({ sub: USER, email: 'c@corp.vn', roles: [], iat_ms: 1 }),
        } as unknown as JwtService,
        revocation,
      );
      let done = false;
      const pending = service.resolveHandshake(client).then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(1999);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await pending;
      expect(done).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a prompt revoked answer is honoured and leaves no timer behind (R2 tester)', async () => {
    jest.useFakeTimers();
    try {
      const revocation = new TokenRevocationService(
        { get: jest.fn().mockResolvedValue('1') } as never,
        { accessTtlSeconds: 900 } as never,
        { revokeAll: jest.fn() } as never,
      );
      const { client } = setup();
      const service = new RealtimeConnectionService(
        {
          verify: () => ({ sub: USER, email: 'c@corp.vn', roles: [], iat_ms: 1 }),
        } as unknown as JwtService,
        revocation,
      );
      await service.resolveHandshake(client);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('Redis GET down: the real service fails open, the socket connects (I7)', async () => {
    const revocation = new TokenRevocationService(
      { get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) } as never,
      { accessTtlSeconds: 900 } as never,
      { revokeAll: jest.fn() } as never,
    );
    const { client } = setup();
    const service = new RealtimeConnectionService(
      {
        verify: () => ({ sub: USER, email: 'c@corp.vn', roles: [], iat_ms: 1 }),
      } as unknown as JwtService,
      revocation,
    );
    await service.resolveHandshake(client);
    service.connect(client);
    expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('assertNotRevoked: a token revoked after connect expires the socket (AC1.10)', async () => {
    const isRevoked = jest.fn().mockResolvedValue(false);
    const { service, client } = setup(isRevoked);
    await service.resolveHandshake(client);
    service.connect(client);
    isRevoked.mockResolvedValue(true);

    await expect(service.assertNotRevoked(client)).rejects.toThrow(
      new WsException('Session revoked'),
    );
    expect(isRevoked).toHaveBeenLastCalledWith(
      expect.objectContaining({ sub: USER, iat_ms: REDIS_NOW_MS - 1_000 }),
    );
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('assertNotRevoked passes a live token', async () => {
    const { service, client } = setup();
    await service.resolveHandshake(client);
    service.connect(client);
    await expect(service.assertNotRevoked(client)).resolves.toBeUndefined();
    expect(client.disconnect).not.toHaveBeenCalled();
    service.disconnect(client);
  });
});
