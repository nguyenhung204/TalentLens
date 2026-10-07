import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

class FakeSocket {
  connected = false;
  handlers = new Map<string, Handler[]>();
  ioHandlers = new Map<string, Handler[]>();
  emit = vi.fn();
  joinResolvers: Array<(ack: unknown) => void> = [];
  emitWithAck = vi.fn((event: string) => {
    if (event !== 'session:join') return Promise.resolve(undefined);
    return new Promise((resolve) => this.joinResolvers.push(resolve));
  });
  io = {
    on: (event: string, handler: Handler) => {
      this.ioHandlers.set(event, [...(this.ioHandlers.get(event) ?? []), handler]);
    },
    removeAllListeners: () => this.ioHandlers.clear(),
  };
  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    return this;
  }
  off(event: string, handler: Handler) {
    this.handlers.set(
      event,
      (this.handlers.get(event) ?? []).filter((h) => h !== handler),
    );
    return this;
  }
  timeout() {
    return { emitWithAck: this.emitWithAck };
  }
  removeAllListeners() {
    this.handlers.clear();
  }
  disconnect() {
    this.connected = false;
  }
  fire(event: string, ...args: unknown[]) {
    (this.handlers.get(event) ?? []).forEach((h) => h(...args));
  }
}

let fakeSocket: FakeSocket;

vi.mock('socket.io-client', () => ({
  io: () => fakeSocket,
}));

import { useSocket } from '@/hooks/use-socket';

const flush = () => act(async () => {
  await Promise.resolve();
  await Promise.resolve();
});

describe('useSocket audio gating', () => {
  beforeEach(() => {
    fakeSocket = new FakeSocket();
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('refuses audio while disconnected instead of letting socket.io buffer it', () => {
    const { result } = renderHook(() => useSocket({ sessionId: 's1' }));
    const ok = result.current.emitAudio(new ArrayBuffer(8));
    expect(ok).toBe(false);
    expect(fakeSocket.emit).not.toHaveBeenCalled();
  });

  it('refuses audio after connect until session:join is acknowledged', async () => {
    const onJoined = vi.fn();
    const { result } = renderHook(() => useSocket({ sessionId: 's1', onJoined }));

    act(() => {
      fakeSocket.connected = true;
      fakeSocket.fire('connect');
    });
    expect(fakeSocket.emitWithAck).toHaveBeenCalledWith(
      'session:join',
      expect.objectContaining({ sessionId: 's1' }),
    );
    expect(result.current.emitAudio(new ArrayBuffer(8))).toBe(false);
    expect(fakeSocket.emit).not.toHaveBeenCalledWith('audio:chunk', expect.anything());

    fakeSocket.joinResolvers.shift()!({ acknowledged: true });
    await flush();
    expect(onJoined).toHaveBeenCalledTimes(1);

    const buffer = new ArrayBuffer(8);
    expect(result.current.emitAudio(buffer)).toBe(true);
    expect(fakeSocket.emit).toHaveBeenCalledWith('audio:chunk', buffer);
  });

  it('signals disconnect and re-joins (with ack) before audio flows again', async () => {
    const onJoined = vi.fn();
    const onDisconnected = vi.fn();
    const { result } = renderHook(() =>
      useSocket({ sessionId: 's1', onJoined, onDisconnected }),
    );
    act(() => {
      fakeSocket.connected = true;
      fakeSocket.fire('connect');
    });
    fakeSocket.joinResolvers.shift()!({ acknowledged: true });
    await flush();

    act(() => {
      fakeSocket.connected = false;
      fakeSocket.fire('disconnect');
    });
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    expect(result.current.emitAudio(new ArrayBuffer(8))).toBe(false);

    act(() => {
      fakeSocket.connected = true;
      fakeSocket.fire('connect');
    });
    expect(result.current.emitAudio(new ArrayBuffer(8))).toBe(false);
    expect(fakeSocket.emitWithAck).toHaveBeenCalledTimes(2);

    fakeSocket.joinResolvers.shift()!({ acknowledged: true });
    await flush();
    expect(onJoined).toHaveBeenCalledTimes(2);
    expect(result.current.emitAudio(new ArrayBuffer(8))).toBe(true);
  });

  it('ignores a late join ack from a connection that already dropped', async () => {
    const onJoined = vi.fn();
    renderHook(() => useSocket({ sessionId: 's1', onJoined }));
    act(() => {
      fakeSocket.connected = true;
      fakeSocket.fire('connect');
    });
    const staleResolve = fakeSocket.joinResolvers.shift()!;
    act(() => {
      fakeSocket.connected = false;
      fakeSocket.fire('disconnect');
    });
    staleResolve({ acknowledged: true });
    await flush();
    expect(onJoined).not.toHaveBeenCalled();
  });
});
