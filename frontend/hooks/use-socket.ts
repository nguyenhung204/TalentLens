'use client';

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { io, Socket } from 'socket.io-client';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import type { StreamStatusPayload } from '@/types/ws-events';

// Exponential backoff with jitter
const INITIAL_DELAY = 1000; // 1 second
const MAX_DELAY = 30000; // 30 seconds
const JITTER_FACTOR = 0.3;
const ACK_TIMEOUT_MS = 10_000;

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
}

interface UseSocketReturn {
  emit: (event: string, ...args: unknown[]) => void;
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
export function useSocket({ sessionId }: UseSocketOptions): UseSocketReturn {
  const socketRef = useRef<Socket | null>(null);
  const setConnectionStatus = useInterviewSessionStore(
    (state) => state.setConnectionStatus
  );

  useEffect(() => {
    const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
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

    // Connection established
    socket.on('connect', () => {
      setConnectionStatus('connected');
      // Emit session:join on initial connect and reconnections
      socket.emit('session:join', { sessionId });
    });

    // Disconnected
    socket.on('disconnect', () => {
      setConnectionStatus('disconnected');
    });

    // Reconnect attempt in progress
    socket.io.on('reconnect_attempt', () => {
      setConnectionStatus('reconnecting');
    });

    // Reconnect success — re-emit session:join to restore context
    socket.io.on('reconnect', () => {
      setConnectionStatus('connected');
      socket.emit('session:join', { sessionId });
    });

    // Handle stream:status events from the server
    socket.on('stream:status', (payload: StreamStatusPayload) => {
      setConnectionStatus(payload.status);
    });

    // Cleanup on unmount
    return () => {
      socket.removeAllListeners();
      socket.io.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [sessionId, setConnectionStatus]);

  const emit = useCallback((event: string, ...args: unknown[]) => {
    socketRef.current?.emit(event, ...args);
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
    () => ({ emit, emitWithAck, on, off }),
    [emit, emitWithAck, on, off],
  );
}
