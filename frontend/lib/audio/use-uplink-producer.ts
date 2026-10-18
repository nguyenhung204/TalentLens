'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { NoiseGatedStream } from '@/lib/audio-noise-gate';
import {
  createMediaRecorderProducer,
  createPcmProducer,
  pickLegacyMimeType,
  type ChunkProducer,
} from './chunk-producer';
import { ensurePcmWorklet } from './pcm-capture';
import { getActiveUplinkFormat, setActiveUplinkFormat } from './uplink-format';

export type CaptureMode = 'pcm' | 'legacy';

/**
 * Owns the uplink chunk producer of the audio recorder: PCM worklet frames
 * (default) or MediaRecorder slices (rollback flag / worklet unavailable).
 */
export function useUplinkProducer(onData: (chunk: Blob) => void) {
  const producerRef = useRef<ChunkProducer | null>(null);
  const captureModeRef = useRef<CaptureMode>('legacy');
  const mimeTypeRef = useRef<string | null>(null);
  const onDataRef = useRef(onData);
  useEffect(() => {
    onDataRef.current = onData;
  }, [onData]);

  /** Decide the mode for a new gate (loads the worklet once per context). */
  const prepareCapture = useCallback(async (gate: NoiseGatedStream): Promise<CaptureMode> => {
    mimeTypeRef.current = pickLegacyMimeType();
    if (getActiveUplinkFormat() !== 'pcm_s16le_16k') return 'legacy';
    try {
      await ensurePcmWorklet(gate.audioContext);
      return 'pcm';
    } catch (error) {
      console.warn('[audio-recorder] PCM worklet unavailable — using MediaRecorder', error);
      return 'legacy';
    }
  }, []);

  const setCaptureMode = useCallback((mode: CaptureMode) => {
    captureModeRef.current = mode;
  }, []);

  /**
   * Start the producer on an open gate. If the PCM node cannot be built,
   * degrade to MediaRecorder for the rest of the capture and publish the real
   * format so the socket re-joins with it.
   */
  const startProducer = useCallback((gate: NoiseGatedStream) => {
    const forward = (chunk: Blob) => onDataRef.current(chunk);
    if (captureModeRef.current === 'pcm') {
      try {
        producerRef.current = createPcmProducer(gate.audioContext, gate.outputNode, forward);
        setActiveUplinkFormat('pcm_s16le_16k');
        return;
      } catch (error) {
        console.warn('[audio-recorder] PCM capture failed — using MediaRecorder', error);
        captureModeRef.current = 'legacy';
      }
    }
    const producer = createMediaRecorderProducer(
      gate.processedStream,
      mimeTypeRef.current ?? pickLegacyMimeType(),
      forward,
    );
    producerRef.current = producer;
    setActiveUplinkFormat(producer.format);
  }, []);

  const stopProducer = useCallback(() => {
    producerRef.current?.stop();
    producerRef.current = null;
  }, []);

  return { producerRef, prepareCapture, setCaptureMode, startProducer, stopProducer };
}
