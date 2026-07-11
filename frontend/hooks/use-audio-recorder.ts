'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

/**
 * Pure function to determine if an audio chunk should be forwarded
 * based on the current flow state. Exported for property testing.
 */
export function shouldForwardChunk(flowState: string): boolean {
  return flowState === 'READY';
}

interface UseAudioRecorderOptions {
  onChunk: (chunk: Blob) => void;
}

interface UseAudioRecorderReturn {
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  isRecording: boolean;
  permissionDenied: boolean;
  audioLevel: number;
}

/**
 * Manages microphone recording via the MediaRecorder API.
 * Captures audio at ≤250ms intervals, gates chunk emission based on
 * flowState from the Zustand store, and exposes audio level data
 * via Web Audio API AnalyserNode.
 */
export function useAudioRecorder({ onChunk }: UseAudioRecorderOptions): UseAudioRecorderReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const onChunkRef = useRef(onChunk);

  // Keep the callback ref up to date without re-running effects
  useEffect(() => {
    onChunkRef.current = onChunk;
  }, [onChunk]);

  // Read flowState from the store for gating
  const flowState = useInterviewSessionStore((state) => state.flowState);
  const flowStateRef = useRef(flowState);
  useEffect(() => {
    flowStateRef.current = flowState;
  }, [flowState]);

  /**
   * Compute audio level from AnalyserNode for visualization.
   * Returns a normalized value between 0 and 1.
   */
  const updateAudioLevelRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    updateAudioLevelRef.current = () => {
      const analyser = analyserRef.current;
      if (!analyser) return;

      const dataArray = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(dataArray);

      // Compute RMS level
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sum += normalized * normalized;
      }
      const rms = Math.sqrt(sum / dataArray.length);
      // Clamp to 0–1 range
      setAudioLevel(Math.min(1, rms * 2));

      animationFrameRef.current = requestAnimationFrame(() => updateAudioLevelRef.current?.());
    };
  });

  /**
   * Start recording from the microphone.
   * Requests permission, sets up MediaRecorder and Web Audio analyser.
   */
  const startRecording = useCallback(async () => {
    // Check if getUserMedia is available
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setPermissionDenied(true);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      setPermissionDenied(false);

      // Set up Web Audio API for audio level visualization
      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyserRef.current = analyser;

      // Start audio level monitoring
      animationFrameRef.current = requestAnimationFrame(() => updateAudioLevelRef.current?.());

      // Determine supported MIME type
      let mimeType = 'audio/webm;codecs=opus';
      if (typeof MediaRecorder.isTypeSupported === 'function' && !MediaRecorder.isTypeSupported(mimeType)) {
        mimeType = 'audio/webm';
      }

      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) {
          // Gate chunk forwarding based on flow state
          if (shouldForwardChunk(flowStateRef.current)) {
            onChunkRef.current(event.data);
          }
        }
      };

      mediaRecorder.start(250); // timeslice: 250ms for ≤250ms chunk intervals
      setIsRecording(true);
    } catch {
      // getUserMedia was denied or failed
      setPermissionDenied(true);
    }
  }, []);

  /**
   * Stop recording and release all microphone resources.
   */
  const stopRecording = useCallback(() => {
    // Stop the animation frame loop
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    // Stop the MediaRecorder
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;

    // Release microphone tracks
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    // Close audio context
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    analyserRef.current = null;

    setIsRecording(false);
    setAudioLevel(0);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopRecording();
    };
  }, [stopRecording]);

  return {
    startRecording,
    stopRecording,
    isRecording,
    permissionDenied,
    audioLevel,
  };
}
