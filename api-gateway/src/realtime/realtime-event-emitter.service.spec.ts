import type { Namespace, Server, Socket } from 'socket.io';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';

describe('RealtimeEventEmitter.countLocalSessionSockets', () => {
  const socket = (id: string, sessionId?: string) =>
    ({ id, data: { sessionId } }) as unknown as Socket;

  const sockets = () =>
    new Map<string, Socket>([
      ['a', socket('a', 'session-1')],
      ['b', socket('b', 'session-1')],
      ['c', socket('c', 'session-2')],
      ['d', socket('d')],
    ]);

  it('reads Namespace.sockets directly (namespaced gateway)', () => {
    const emitter = new RealtimeEventEmitter();
    emitter.bind({ sockets: sockets() } as unknown as Namespace);

    expect(emitter.countLocalSessionSockets('session-1', 'a')).toBe(1);
    expect(emitter.countLocalSessionSockets('session-2', 'a')).toBe(1);
    expect(emitter.countLocalSessionSockets('session-2', 'c')).toBe(0);
  });

  it('reads Server.sockets.sockets (root server)', () => {
    const emitter = new RealtimeEventEmitter();
    emitter.bind({ sockets: { sockets: sockets() } } as unknown as Server);

    expect(emitter.countLocalSessionSockets('session-1', 'x')).toBe(2);
  });

  it('returns 0 before the gateway is bound', () => {
    expect(
      new RealtimeEventEmitter().countLocalSessionSockets('session-1', 'a'),
    ).toBe(0);
  });
});
