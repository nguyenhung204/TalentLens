'use client';

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { NoiseGatedStream } from '@/lib/audio-noise-gate';
import { createAudioLevelStore } from './audio-level-store';
import { LowInputLevelDetector } from './low-input-level';
import type { MicHealthEvent } from './mic-health-events';

/** Keep the meter responsive without scheduling a React render on every RAF. */
export const METER_UPDATE_INTERVAL_MS = 100;

interface UseMicLevelLoopOptions {
  gateRef: MutableRefObject<NoiseGatedStream | null>;
  /** True while uplink chunks are being produced (not paused for TTS). */
  isProducing: () => boolean;
  onHealth: (event: MicHealthEvent) => void;
}

/**
 * RAF loop over the noise gate: post-gate meter level, clipping flag, and
 * the quiet-speech (low_input_level) detector, which only judges while the
 * candidate is expected to talk (chunks being produced).
 */
export function useMicLevelLoop({ gateRef, isProducing, onHealth }: UseMicLevelLoopOptions) {
  const [audioLevelStore] = useState(createAudioLevelStore);
  const [isClipping, setIsClipping] = useState(false);
  const isClippingRef = useRef(false);
  const animationFrameRef = useRef<number | null>(null);
  const lastMeterUpdateAtRef = useRef(0);
  const lastLevelTickRef = useRef(0);
  const lowInputRef = useRef<LowInputLevelDetector | null>(null);
  const isProducingRef = useRef(isProducing);
  const onHealthRef = useRef(onHealth);
  useEffect(() => {
    isProducingRef.current = isProducing;
    onHealthRef.current = onHealth;
  }, [isProducing, onHealth]);

  const detector = useCallback(() => {
    lowInputRef.current ??= new LowInputLevelDetector();
    return lowInputRef.current;
  }, []);

  /** Close an open low-input episode (mic paused/stopped: no verdict). */
  const resetLowInput = useCallback(() => {
    lastLevelTickRef.current = 0;
    const transition = detector().reset();
    if (transition) {
      onHealthRef.current({
        type: 'low_input_level',
        phase: 'end',
        atMs: Date.now(),
        durationMs: transition.durationMs,
      });
    }
  }, [detector]);

  const trackInputLevel = useCallback(
    (gate: NoiseGatedStream, timestamp: number) => {
      if (!isProducingRef.current()) {
        resetLowInput();
        return;
      }
      const delta = lastLevelTickRef.current ? timestamp - lastLevelTickRef.current : 0;
      lastLevelTickRef.current = timestamp;
      const transition = detector().update(gate.getInputRms(), delta);
      if (transition) {
        onHealthRef.current({
          type: 'low_input_level',
          phase: transition.kind,
          atMs: Date.now(),
          durationMs: transition.durationMs,
        });
      }
    },
    [detector, resetLowInput],
  );

  const stopLevelLoop = useCallback(() => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    resetLowInput();
    lastMeterUpdateAtRef.current = 0;
    audioLevelStore.setLevel(0);
    isClippingRef.current = false;
    setIsClipping(false);
  }, [audioLevelStore, resetLowInput]);

  const startLevelLoop = useCallback(() => {
    stopLevelLoop();
    const tick = (timestamp: number) => {
      const gate = gateRef.current;
      if (!gate) return;
      if (timestamp - lastMeterUpdateAtRef.current >= METER_UPDATE_INTERVAL_MS) {
        lastMeterUpdateAtRef.current = timestamp;
        audioLevelStore.setLevel(gate.getLevel());
        trackInputLevel(gate, timestamp);
        const clipping = gate.getClipping();
        if (clipping !== isClippingRef.current) {
          isClippingRef.current = clipping;
          setIsClipping(clipping);
        }
      }
      animationFrameRef.current = requestAnimationFrame(tick);
    };
    animationFrameRef.current = requestAnimationFrame(tick);
  }, [audioLevelStore, gateRef, stopLevelLoop, trackInputLevel]);

  return { audioLevelStore, isClipping, startLevelLoop, stopLevelLoop, resetLowInput };
}
