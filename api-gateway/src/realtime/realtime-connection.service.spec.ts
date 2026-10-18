import { Socket } from 'socket.io';
import { JwtService } from '../auth/jwt.service';
import {
  AUTH_EXPIRED_EVENT,
  LIVE_SESSION_SOCKET_MAX_MS,
  RealtimeConnectionService,
} from './realtime-connection.service';

describe('RealtimeConnectionService token expiry', () => {
  const NOW_MS = 1_800_000_000_000;
  const verify = jest.fn();
  const service = new RealtimeConnectionService({
    verify,
  } as unknown as JwtService);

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

  it('emits auth:expired and disconnects when the access token expires', () => {
    const client = socket();
    service.connect(client);
    expect(client.data.tokenExp).toBe(NOW_MS / 1000 + 900);

    jest.advanceTimersByTime(899_000);
    expect(client.disconnect).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1_000);
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('clears the expiry timer when the socket disconnects first', () => {
    const client = socket();
    service.connect(client);
    service.disconnect(client);

    jest.advanceTimersByTime(900_000);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('rejects session:join with an expired token', () => {
    const client = socket();
    service.connect(client);
    service.disconnect(client); // simulate a timer that has not fired yet
    jest.setSystemTime(NOW_MS + 901_000);

    expect(() => service.assertTokenActive(client)).toThrow('Token expired');
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('accepts session:join while the token is valid', () => {
    const client = socket();
    service.connect(client);

    expect(() => service.assertTokenActive(client)).not.toThrow();
    service.disconnect(client);
  });

  it('keeps a socket that joined a live session past token expiry', () => {
    const client = socket();
    service.connect(client);
    service.extendForLiveSession(client);

    jest.advanceTimersByTime(900_000);
    expect(client.disconnect).not.toHaveBeenCalled();

    jest.advanceTimersByTime(LIVE_SESSION_SOCKET_MAX_MS - 900_000);
    expect(client.emit).toHaveBeenCalledWith(AUTH_EXPIRED_EVENT, {
      reason: 'token_expired',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('still rejects a new session:join once the token itself expired', () => {
    const client = socket();
    service.connect(client);
    service.extendForLiveSession(client);
    jest.setSystemTime(NOW_MS + 901_000);

    expect(() => service.assertTokenActive(client)).toThrow('Token expired');
  });

  it('never shortens a token that outlives the live window', () => {
    const longExp = NOW_MS / 1000 + 3600;
    verify.mockReturnValue({ sub: 'user-1', roles: [], exp: longExp });
    const client = socket();
    service.connect(client);
    service.extendForLiveSession(client);

    jest.advanceTimersByTime(LIVE_SESSION_SOCKET_MAX_MS);
    expect(client.disconnect).not.toHaveBeenCalled();
    jest.advanceTimersByTime(3600_000 - LIVE_SESSION_SOCKET_MAX_MS);
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });
});
