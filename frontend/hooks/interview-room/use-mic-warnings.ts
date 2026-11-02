'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { TFunction } from '@/lib/i18n';
import { useMicHealthEvents, type MicHealthEvent } from '@/lib/audio/mic-health-events';
import { micHealthToSignal } from '@/lib/proctoring/mic-health-bridge';
import type { MicSignalReport } from '@/lib/proctoring/use-proctor-reporter';
import { showToast } from '@/components/toast-stack';
import type { RoomGate } from './types';

/** Toast duration after a successful mic switch. */
export const DEVICE_SWITCHED_TOAST_MS = 2_500;
/** Minimum gap between two mic-clipping warnings. */
const CLIP_WARN_THROTTLE_MS = 15_000;
/** Clipping toast stays longer: the fix (lower mic gain) takes reading. */
const CLIP_WARN_TOAST_MS = 6_000;
/** Minimum gap between two "speak louder" reminders. */
const LOW_INPUT_WARN_THROTTLE_MS = 30_000;
const MIC_WARN_TOAST_MS = 6_000;

interface Options {
  t: TFunction;
  roomGate: RoomGate;
  isClipping: boolean;
  currentQuestionIndex: number;
  reportMicSignal: (report: MicSignalReport) => void;
}

/**
 * Candidate-facing mic warnings (throttled toasts). Proctoring persistence of
 * the same events is handled by the proctor reporter via `reportMicSignal`.
 */
export function useMicWarnings({
  t,
  roomGate,
  isClipping,
  currentQuestionIndex,
  reportMicSignal,
}: Options) {
  // Warn (throttled) when the mic is clipping — a hot input distorts the audio
  // and makes STT hallucinate. The limiter tames the encoder, but hardware
  // clipping can only be fixed by the candidate lowering the mic gain.
  const lastClipWarnRef = useRef(0);
  useEffect(() => {
    if (!isClipping || roomGate !== 'active') return;
    const now = Date.now();
    if (now - lastClipWarnRef.current < CLIP_WARN_THROTTLE_MS) return;
    lastClipWarnRef.current = now;
    showToast(t('mic.clipping'), 'error', CLIP_WARN_TOAST_MS);
  }, [isClipping, roomGate, t]);

  // Quiet voice / lost mic: tell the candidate what to do.
  const lastLowInputWarnRef = useRef(0);
  const handleMicHealth = useCallback(
    (event: MicHealthEvent) => {
      if (roomGate !== 'active') return;
      const signal = micHealthToSignal(event, currentQuestionIndex);
      if (signal) reportMicSignal(signal);
      if (event.type === 'low_input_level') {
        if (event.phase !== 'start') return;
        const now = Date.now();
        if (now - lastLowInputWarnRef.current < LOW_INPUT_WARN_THROTTLE_MS) return;
        lastLowInputWarnRef.current = now;
        showToast(t('room.audio.lowInput'), 'warning', MIC_WARN_TOAST_MS);
      } else if (event.type === 'mic_muted' && event.phase === 'start') {
        showToast(t('room.audio.micMuted'), 'warning', MIC_WARN_TOAST_MS);
      } else if (event.type === 'mic_ended') {
        showToast(t('room.audio.micEnded'), 'warning', MIC_WARN_TOAST_MS);
      } else if (event.type === 'mic_recovered') {
        showToast(t('room.audio.micRecovered'), 'success', DEVICE_SWITCHED_TOAST_MS);
      } else if (event.type === 'mic_recover_failed') {
        showToast(t('room.audio.micRecoverFailed'), 'error', MIC_WARN_TOAST_MS);
      }
    },
    [roomGate, t, reportMicSignal, currentQuestionIndex],
  );
  useMicHealthEvents(handleMicHealth);
}
