'use client';

import { useEffect, useCallback } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import type { StreamStatusPayload, StreamDataLossPayload } from '@/types/ws-events';

/**
 * Formats the data loss notification message with the dropped byte count.
 * Exported as a pure function for property-based testing.
 */
export function formatDataLossMessage(droppedBytes: number): string {
  return `Some audio may not have been captured (${droppedBytes} bytes dropped)`;
}

interface SocketLike {
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  off: (event: string, handler: (...args: unknown[]) => void) => void;
}

interface UseFlowControlOptions {
  socket: SocketLike;
  onDataLossNotification?: (message: string) => void;
}

interface UseFlowControlReturn {
  flowState: 'READY' | 'WAIT';
}

/**
 * Tracks the READY/WAIT flow state from server `stream:status` events
 * and triggers toast notifications on `stream:data_loss` events.
 *
 * Updates the Zustand store's `flowState` to gate audio chunk forwarding,
 * and also keeps `connectionStatus` in sync with stream status changes.
 */
export function useFlowControl({
  socket,
  onDataLossNotification,
}: UseFlowControlOptions): UseFlowControlReturn {
  const flowState = useInterviewSessionStore((state) => state.flowState);
  const setFlowState = useInterviewSessionStore((state) => state.setFlowState);
  const setConnectionStatus = useInterviewSessionStore(
    (state) => state.setConnectionStatus
  );

  const handleStreamStatus = useCallback(
    (payload: StreamStatusPayload) => {
      switch (payload.status) {
        case 'connected':
          setFlowState('READY');
          break;
        case 'buffering':
        case 'disconnected':
          setFlowState('WAIT');
          break;
      }
      setConnectionStatus(payload.status);
    },
    [setFlowState, setConnectionStatus]
  );

  const handleDataLoss = useCallback(
    (payload: StreamDataLossPayload) => {
      const message = formatDataLossMessage(payload.droppedBytes);
      onDataLossNotification?.(message);
    },
    [onDataLossNotification]
  );

  useEffect(() => {
    socket.on('stream:status', handleStreamStatus as (...args: unknown[]) => void);
    socket.on('stream:data_loss', handleDataLoss as (...args: unknown[]) => void);

    return () => {
      socket.off('stream:status', handleStreamStatus as (...args: unknown[]) => void);
      socket.off('stream:data_loss', handleDataLoss as (...args: unknown[]) => void);
    };
  }, [socket, handleStreamStatus, handleDataLoss]);

  return { flowState };
}
