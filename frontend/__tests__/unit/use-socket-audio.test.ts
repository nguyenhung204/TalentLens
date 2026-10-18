import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

class FakeSocket {
  connected = false;
  active = true;
  connect = vi.fn(() => {
    this.active = true;
  });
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

const refreshSession = vi.fn();
vi.mock('@/lib/api-client', () => ({
  refreshSession: () => refreshSession(),
}));

import { MAX_AUTH_RECOVERY_ATTEMPTS, useSocket } from '@/hooks/use-socket';
import {
  resetUplinkFormatForTests,
  setActiveUplinkFormat,
} from '@/lib/audio/uplink-format';

describe('useSocket uplink audioFormat (R4 P1)', () => {
  beforeEach(() => {
    fakeSocket = new FakeSocket();
  });
  afterEach(() => {
    resetUplinkFormatForTests();
    vi.clearAllMocks();
  });

  it('declares the active uplink format in session:join', () => {
    setActiveUplinkFormat('pcm_s16le_16k');
    renderHook(() => useSocket({ sessionId: 's1' }));
    act(() => {
      fakeSocket.connected = true;
      fakeSocket.fire('connect');
    });
    expect(fakeSocket.emitWithAck).toHaveBeenCalledWith(
      'session:join',
      expect.objectContaining({ sessionId: 's1', audioFormat: 'pcm_s16le_16k' }),
    );
  });

  it('cycles the connection when the recorder falls back to another format', () => {
    setActiveUplinkFormat('pcm_s16le_16k');
    const disconnect = vi.spyOn(fakeSocket, 'disconnect');
    renderHook(() => useSocket({ sessionId: 's1' }));
    act(() => {
      fakeSocket.connected = true;
      fakeSocket.fire('connect');
    });
    act(() => setActiveUplinkFormat('webm_opus'));
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });
});
import { useInterviewSessionStore } from '@/stores/interview-session-store';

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

describe('useSocket recovery after a server-side rejection (H8)', () => {
  beforeEach(() => {
    fakeSocket = new FakeSocket();
    refreshSession.mockReset();
    useInterviewSessionStore.getState().reset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const serverDisconnect = () =>
    act(() => {
      fakeSocket.connected = false;
      fakeSocket.active = false;
      fakeSocket.fire('disconnect', 'io server disconnect');
    });

  it('refreshes the session and reconnects when the server drops the socket', async () => {
    refreshSession.mockResolvedValue({ id: 'u1' });
    renderHook(() => useSocket({ sessionId: 's1' }));

    serverDisconnect();
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(useInterviewSessionStore.getState().connectionStatus).toBe('reconnecting');

    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('surfaces session_expired when the refresh fails', async () => {
    refreshSession.mockResolvedValue(null);
    renderHook(() => useSocket({ sessionId: 's1' }));

    serverDisconnect();
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(fakeSocket.connect).not.toHaveBeenCalled();
    expect(useInterviewSessionStore.getState().connectionStatus).toBe('session_expired');
  });

  it('recovers from a handshake refused by middleware (inactive connect_error)', async () => {
    refreshSession.mockResolvedValue({ id: 'u1' });
    renderHook(() => useSocket({ sessionId: 's1' }));

    act(() => {
      fakeSocket.active = false;
      fakeSocket.fire('connect_error', new Error('unauthorized'));
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('leaves transport-level connect errors to socket.io backoff', () => {
    renderHook(() => useSocket({ sessionId: 's1' }));
    act(() => {
      fakeSocket.active = true;
      fakeSocket.fire('connect_error', new Error('xhr poll error'));
    });
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('stops after the attempt budget when the server keeps refusing', async () => {
    refreshSession.mockResolvedValue({ id: 'u1' });
    renderHook(() => useSocket({ sessionId: 's1' }));

    for (let i = 0; i < MAX_AUTH_RECOVERY_ATTEMPTS + 2; i += 1) {
      serverDisconnect();
      await act(async () => {
        await vi.runAllTimersAsync();
      });
    }

    expect(refreshSession).toHaveBeenCalledTimes(MAX_AUTH_RECOVERY_ATTEMPTS);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(MAX_AUTH_RECOVERY_ATTEMPTS);
    expect(useInterviewSessionStore.getState().connectionStatus).toBe('disconnected');
  });

  it('does not reconnect after unmount while a refresh is in flight', async () => {
    let resolveRefresh!: (user: unknown) => void;
    refreshSession.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    const { unmount } = renderHook(() => useSocket({ sessionId: 's1' }));

    serverDisconnect();
    unmount();
    await act(async () => {
      resolveRefresh({ id: 'u1' });
      await vi.runAllTimersAsync();
    });
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });
});
