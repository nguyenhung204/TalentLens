'use client';

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { io, Socket } from 'socket.io-client';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { getApiBaseUrl } from '@/lib/api-url';
import { refreshSession } from '@/lib/api-client';
import type { StreamStatusPayload } from '@/types/ws-events';
import {
  getActiveUplinkFormat,
  subscribeUplinkFormat,
  type AudioUplinkFormat,
} from '@/lib/audio/uplink-format';

// Exponential backoff with jitter
const INITIAL_DELAY = 1000; // 1 second
const MAX_DELAY = 30000; // 30 seconds
const JITTER_FACTOR = 0.3;
const ACK_TIMEOUT_MS = 10_000;
/**
 * Server-side rejections (expired access cookie -> `disconnect(true)`) are not
 * retried by socket.io. Each one rotates the session once, then reconnects;
 * the budget resets after a joined connection so a later expiry recovers too.
 */
export const MAX_AUTH_RECOVERY_ATTEMPTS = 3;
/** socket.io reason when the server called `socket.disconnect(true)`. */
const SERVER_DISCONNECT_REASON = 'io server disconnect';

/**
 * `session:join` payload (contract P1). `audioFormat` tells the gateway how to
 * decode the mic uplink; omitted → server auto-detects (legacy clients).
 */
export function buildJoinPayload(
  sessionId: string,
  recoverTurnId: string | undefined,
  audioFormat: AudioUplinkFormat | undefined,
): { sessionId: string; recoverTurnId?: string; audioFormat?: AudioUplinkFormat } {
  return {
    sessionId,
    recoverTurnId,
    ...(audioFormat ? { audioFormat } : {}),
  };
}

/**
 * Compute reconnection delay with exponential backoff and bounded jitter.
 * Exported for property testing.
 */
export function getReconnectDelay(attempt: number): number {
  const delay = Math.min(INITIAL_DELAY * Math.pow(2, attempt), MAX_DELAY);
  const jitter = delay * JITTER_FACTOR * Math.random();
  return delay + jitter;
}

interface UseSocketOptions {
  sessionId: string;
  /** `session:join` was acknowledged on the current connection. */
  onJoined?: () => void;
  /** The transport dropped (fires before socket.io starts reconnecting). */
  onDisconnected?: () => void;
}

interface UseSocketReturn {
  emit: (event: string, ...args: unknown[]) => void;
  /**
   * Send one mic chunk only if the socket is connected AND the session join
   * was acknowledged. Returns false instead of letting socket.io queue it:
   * queued chunks are flushed before `session:join` on reconnect and the
   * gateway rejects them.
   */
  emitAudio: (buffer: ArrayBuffer) => boolean;
  emitWithAck: (event: string, ...args: unknown[]) => Promise<unknown>;
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  off: (event: string, handler: (...args: unknown[]) => void) => void;
}

/**
 * Manages the Socket.IO connection lifecycle for the interview session.
 * Connects to the API Gateway `/interview` namespace, authenticating with the
 * httpOnly access-token cookie the browser attaches to the handshake, handles
 * reconnection with exponential backoff, and updates the Zustand store with
 * connection status changes.
 */
export function useSocket({
  sessionId,
  onJoined,
  onDisconnected,
}: UseSocketOptions): UseSocketReturn {
  const socketRef = useRef<Socket | null>(null);
  const joinedRef = useRef(false);
  const onJoinedRef = useRef(onJoined);
  const onDisconnectedRef = useRef(onDisconnected);
  const setConnectionStatus = useInterviewSessionStore(
    (state) => state.setConnectionStatus
  );

  useEffect(() => {
    onJoinedRef.current = onJoined;
    onDisconnectedRef.current = onDisconnected;
  }, [onJoined, onDisconnected]);

  useEffect(() => {
    const apiBase = getApiBaseUrl();
    const socket = io(`${apiBase}/interview`, {
      // Auth rides on the httpOnly cookie, which the browser sends with the
      // handshake — no token is ever readable from JavaScript.
      withCredentials: true,
      reconnection: true,
      reconnectionDelay: INITIAL_DELAY,
      reconnectionDelayMax: MAX_DELAY,
      randomizationFactor: JITTER_FACTOR,
      transports: ['websocket'],
    });

    socketRef.current = socket;
    joinedRef.current = false;
    let disposed = false;
    /** Bumped per connection so a late ack from an old one is ignored. */
    let connectionSeq = 0;
    let rejoinTimer: ReturnType<typeof setTimeout> | null = null;
    let authRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
    let authRecoveryAttempts = 0;
    let authRecoveryPending = false;

    const clearRejoinTimer = () => {
      if (rejoinTimer) {
        clearTimeout(rejoinTimer);
        rejoinTimer = null;
      }
    };

    /**
     * The server dropped us (typically an expired access token) and socket.io
     * will not reconnect on its own: rotate the cookie via the shared refresh
     * promise, then reconnect with backoff. A failed refresh means the session
     * is gone - surface that instead of sitting in "disconnected" forever.
     */
    const recoverFromServerRejection = () => {
      if (disposed || authRecoveryPending) return;
      if (authRecoveryAttempts >= MAX_AUTH_RECOVERY_ATTEMPTS) {
        // Refresh keeps succeeding but the server keeps refusing: not an
        // expiry the client can fix.
        setConnectionStatus('disconnected');
        return;
      }
      const attempt = authRecoveryAttempts;
      authRecoveryAttempts += 1;
      authRecoveryPending = true;
      setConnectionStatus('reconnecting');
      void refreshSession().then((user) => {
        authRecoveryPending = false;
        if (disposed) return;
        if (!user) {
          setConnectionStatus('session_expired');
          return;
        }
        authRecoveryTimer = setTimeout(() => {
          authRecoveryTimer = null;
          if (!disposed && !socket.connected) socket.connect();
        }, getReconnectDelay(attempt));
      });
    };

    const rejoinSession = (seq: number, attempt: number) => {
      if (disposed || seq !== connectionSeq || !socket.connected) return;
      const state = useInterviewSessionStore.getState();
      const recoverTurnId = state.isProcessing
        ? undefined
        : state.currentQuestion?.turnId;
      socket
        .timeout(ACK_TIMEOUT_MS)
        .emitWithAck('session:join', buildJoinPayload(sessionId, recoverTurnId, getActiveUplinkFormat()))
        .then((ack: unknown) => {
          if (disposed || seq !== connectionSeq || !socket.connected) return;
          if (
            typeof ack === 'object' &&
            ack !== null &&
            (ack as { acknowledged?: unknown }).acknowledged === false
          ) {
            throw new Error('session:join not acknowledged');
          }
          joinedRef.current = true;
          authRecoveryAttempts = 0;
          onJoinedRef.current?.();
        })
        .catch(() => {
          if (disposed || seq !== connectionSeq || !socket.connected) return;
          // Join is idempotent server-side; keep trying on this connection so
          // audio is never stuck behind a lost ack.
          clearRejoinTimer();
          rejoinTimer = setTimeout(
            () => rejoinSession(seq, attempt + 1),
            getReconnectDelay(Math.min(attempt, 4)),
          );
        });
    };

    // Connection established
    socket.on('connect', () => {
      connectionSeq += 1;
      joinedRef.current = false;
      clearRejoinTimer();
      setConnectionStatus('connected');
      rejoinSession(connectionSeq, 0);
    });

    // Disconnected
    socket.on('disconnect', (reason: Socket.DisconnectReason) => {
      connectionSeq += 1;
      clearRejoinTimer();
      const wasJoined = joinedRef.current;
      joinedRef.current = false;
      setConnectionStatus('disconnected');
      if (wasJoined) onDisconnectedRef.current?.();
      if (reason === SERVER_DISCONNECT_REASON) recoverFromServerRejection();
    });

    // A handshake refused by server middleware leaves the socket inactive
    // (no automatic retry); transport errors keep `active` and socket.io
    // backs off by itself.
    socket.on('connect_error', () => {
      if (!socket.active) recoverFromServerRejection();
    });

    // Reconnect attempt in progress
    socket.io.on('reconnect_attempt', () => {
      setConnectionStatus('reconnecting');
    });

    // The recorder fell back to another uplink format (worklet failed to
    // load). The gateway stream was opened with the old format, so cycle the
    // connection: the new one joins with the real format and a fresh stream.
    const unsubscribeFormat = subscribeUplinkFormat(() => {
      if (disposed || !socket.connected) return;
      socket.disconnect();
      socket.connect();
    });

    // Handle stream:status events from the server
    socket.on('stream:status', (payload: StreamStatusPayload) => {
      setConnectionStatus(payload.status);
    });

    // Cleanup on unmount
    return () => {
      disposed = true;
      unsubscribeFormat();
      clearRejoinTimer();
      if (authRecoveryTimer) clearTimeout(authRecoveryTimer);
      joinedRef.current = false;
      socket.removeAllListeners();
      socket.io.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [sessionId, setConnectionStatus]);

  const emit = useCallback((event: string, ...args: unknown[]) => {
    socketRef.current?.emit(event, ...args);
  }, []);

  const emitAudio = useCallback((buffer: ArrayBuffer): boolean => {
    const socket = socketRef.current;
    if (!socket || !socket.connected || !joinedRef.current) return false;
    socket.emit('audio:chunk', buffer);
    return true;
  }, []);

  /**
   * Lifecycle signals change Temporal state, so fire-and-forget is unsafe.
   * A timeout is intentionally surfaced to the room UI rather than allowing it
   * to enter the interview while the server may never have received the event.
   */
  const emitWithAck = useCallback(
    async (event: string, ...args: unknown[]): Promise<unknown> => {
      const socket = socketRef.current;
      if (!socket) {
        throw new Error('Interview connection is not ready');
      }
      return socket.timeout(ACK_TIMEOUT_MS).emitWithAck(event, ...args);
    },
    [],
  );

  const on = useCallback((event: string, handler: (...args: unknown[]) => void) => {
    socketRef.current?.on(event, handler);
  }, []);

  const off = useCallback((event: string, handler: (...args: unknown[]) => void) => {
    socketRef.current?.off(event, handler);
  }, []);

  // Stable identity — a fresh object each render rebinds interview session
  // listeners and was clearing Dual-Timer commit timers mid-grace (AI "freeze").
  return useMemo(
    () => ({ emit, emitAudio, emitWithAck, on, off }),
    [emit, emitAudio, emitWithAck, on, off],
  );
}
