'use client';

import { useCallback, useEffect } from 'react';
import { assertCandidateEventAcknowledged } from '@/lib/interview/session-question-storage';
import type { SocketListen } from './types';

interface UseSessionSignalsOptions {
  sessionId: string;
  autoStartMic: boolean;
  socketEmitWithAck: (event: string, payload: unknown) => Promise<unknown>;
  socketOn: SocketListen;
  socketOff: SocketListen;
}

/** Candidate → gateway readiness signals (ready / joined acks). */
export function useSessionSignals({
  sessionId,
  autoStartMic,
  socketEmitWithAck,
  socketOn,
  socketOff,
}: UseSessionSignalsOptions) {
  const sendReady = useCallback(async () => {
    const ack = await socketEmitWithAck('session:ready', { sessionId });
    assertCandidateEventAcknowledged(ack, 'ready');
  }, [socketEmitWithAck, sessionId]);

  const sendJoined = useCallback(async () => {
    const ack = await socketEmitWithAck('session:joined', { sessionId });
    assertCandidateEventAcknowledged(ack, 'joined');
  }, [socketEmitWithAck, sessionId]);

  // useSocket restores `session:join` after a transport reconnect. Re-send the
  // idempotent joined signal once the room is active so Redis-backed pending
  // questions are replayed even when the reconnect lands on another Gateway.
  useEffect(() => {
    if (!autoStartMic) return;
    const handleConnected = (payload: unknown) => {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        (payload as { status?: unknown }).status === 'connected'
      ) {
        void sendJoined().catch(() => undefined);
      }
    };
    socketOn('stream:status', handleConnected);
    return () => socketOff('stream:status', handleConnected);
  }, [autoStartMic, sendJoined, socketOn, socketOff]);

  return { sendReady, sendJoined };
}
