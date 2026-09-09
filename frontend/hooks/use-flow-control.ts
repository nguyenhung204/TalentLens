'use client';

import { useEffect, useCallback } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import type { StreamStatusPayload, StreamDataLossPayload } from '@/types/ws-events';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';

/**
 * Formats the data loss notification message with the dropped byte count.
 * Exported as a pure function for property-based testing.
 */
export function formatDataLossMessage(
  droppedBytes: number,
  locale: Locale = 'en',
): string {
  return translate(locale, 'toast.audioDataLoss', { bytes: droppedBytes });
}

function activeInterviewLocale(): Locale {
  if (typeof document === 'undefined') return 'en';
  return document.documentElement.lang?.toLowerCase().startsWith('vi')
    ? 'vi'
    : 'en';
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
        case 'checking_microphone':
          // Keep forwarding enabled: a resumed recorder must be able to repair
          // the stream immediately instead of being trapped behind WAIT.
          setFlowState('READY');
          break;
      }
      setConnectionStatus(payload.status);
    },
    [setFlowState, setConnectionStatus]
  );

  const handleDataLoss = useCallback(
    (payload: StreamDataLossPayload) => {
      const message = formatDataLossMessage(
        payload.droppedBytes,
        activeInterviewLocale(),
      );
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
