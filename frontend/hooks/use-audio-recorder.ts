'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { acquireInterviewMicrophone } from '@/lib/media-constraints';
import { createNoiseGatedStream, type NoiseGatedStream } from '@/lib/audio-noise-gate';
import {
  createAudioLevelStore,
  type AudioLevelSource,
} from '@/lib/audio/audio-level-store';
import {
  listAudioInputDevices,
  readPreferredAudioInputId,
  resolvePreferredAudioInputId,
  writePreferredAudioInputId,
  type AudioInputDevice,
} from '@/lib/audio-devices';

/**
 * Pure function to determine if an audio chunk should be forwarded
 * based on the current flow state and half-duplex TTS gate.
 * Exported for property testing.
 */
export function shouldForwardChunk(
  flowState: string,
  isTTSPlaying = false,
): boolean {
  if (isTTSPlaying) return false;
  return flowState === 'READY';
}

/** Keep the meter responsive without scheduling a React render on every RAF. */
const METER_UPDATE_INTERVAL_MS = 100;

interface UseAudioRecorderOptions {
  onChunk: (chunk: Blob) => void;
  /** Fired when the active mic disappears and a fallback is applied. */
  onDeviceLost?: (fallbackDeviceId: string | null) => void;
}

interface UseAudioRecorderReturn {
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  /** Pause MediaRecorder without releasing the mic (used while TTS plays). */
  pauseSending: () => void;
  /** Start a fresh MediaRecorder on the existing mic stream (new WebM header). */
  resumeSending: () => void;
  /**
   * If chunks are currently being produced, close the current WebM segment and
   * start a new one so the next chunk carries a container header (e.g. after
   * a socket reconnect). No-op while paused — resumeSending starts fresh anyway.
   */
  restartSegment: () => void;
  /** Hotswap capture device: dispose gate, new stream, new MediaRecorder. */
  setAudioInputDevice: (deviceId: string) => Promise<boolean>;
  isRecording: boolean;
  permissionDenied: boolean;
  /**
   * Live 0..1 mic level as an external store. Subscribe only where it is
   * drawn (useAudioLevel) so the meter does not re-render the whole room.
   */
  audioLevelSource: AudioLevelSource;
  /** True while the mic input is clipping (too hot) — driven by the noise gate. */
  isClipping: boolean;
  audioInputs: AudioInputDevice[];
  selectedDeviceId: string | null;
}

function pickMimeType(): string {
  let mimeType = 'audio/webm;codecs=opus';
  if (
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function' &&
    !MediaRecorder.isTypeSupported(mimeType)
  ) {
    mimeType = 'audio/webm';
  }
  return mimeType;
}

/**
 * Thrown inside openCapture when the capture it was opening was superseded
 * (stopRecording / unmount / device swap) while a permission prompt or the
 * noise-gate setup was pending. Never surfaced as a permission failure.
 */
class StaleCaptureError extends Error {
  constructor() {
    super('Microphone capture superseded');
    this.name = 'StaleCaptureError';
  }
}

function stopStreamTracks(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop());
}

/**
 * Manages microphone recording via the MediaRecorder API.
 * Captures audio at ≤250ms intervals through a gentle Web Audio noise gate,
 * gates chunk emission based on flowState, and supports mid-session mic hotswap.
 */
export function useAudioRecorder({
  onChunk,
  onDeviceLost,
}: UseAudioRecorderOptions): UseAudioRecorderReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [audioLevelStore] = useState(createAudioLevelStore);
  const [isClipping, setIsClipping] = useState(false);
  const isClippingRef = useRef(false);
  const [audioInputs, setAudioInputs] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(
    () => readPreferredAudioInputId(),
  );

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const rawStreamRef = useRef<MediaStream | null>(null);
  const gateRef = useRef<NoiseGatedStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const onChunkRef = useRef(onChunk);
  const onDeviceLostRef = useRef(onDeviceLost);
  const mimeTypeRef = useRef('audio/webm;codecs=opus');
  const selectedDeviceIdRef = useRef(selectedDeviceId);
  const lastMeterUpdateAtRef = useRef(0);
  const sendingPausedRef = useRef(false);
  const swapLockRef = useRef(false);
  /**
   * Bumped by every disposeCapture. An openCapture that resumes from an await
   * with an older generation lost its race and must release what it acquired.
   */
  const captureGenerationRef = useRef(0);
  /** Shared by concurrent startRecording calls so the mic is opened once. */
  const startInFlightRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    onChunkRef.current = onChunk;
  }, [onChunk]);
  useEffect(() => {
    onDeviceLostRef.current = onDeviceLost;
  }, [onDeviceLost]);
  useEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  const flowState = useInterviewSessionStore((state) => state.flowState);
  const isTTSPlaying = useInterviewSessionStore((state) => state.isTTSPlaying);
  const flowStateRef = useRef(flowState);
  const isTTSPlayingRef = useRef(isTTSPlaying);
  useEffect(() => {
    flowStateRef.current = flowState;
  }, [flowState]);
  useEffect(() => {
    isTTSPlayingRef.current = isTTSPlaying;
  }, [isTTSPlaying]);

  const stopLevelLoop = useCallback(() => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    lastMeterUpdateAtRef.current = 0;
    audioLevelStore.setLevel(0);
    isClippingRef.current = false;
    setIsClipping(false);
  }, [audioLevelStore]);

  const startLevelLoop = useCallback(() => {
    stopLevelLoop();
    const tick = (timestamp: number) => {
      const gate = gateRef.current;
      if (!gate) return;
      if (timestamp - lastMeterUpdateAtRef.current >= METER_UPDATE_INTERVAL_MS) {
        lastMeterUpdateAtRef.current = timestamp;
        audioLevelStore.setLevel(gate.getLevel());
        const clipping = gate.getClipping();
        if (clipping !== isClippingRef.current) {
          isClippingRef.current = clipping;
          setIsClipping(clipping);
        }
      }
      animationFrameRef.current = requestAnimationFrame(tick);
    };
    animationFrameRef.current = requestAnimationFrame(tick);
  }, [audioLevelStore, stopLevelLoop]);

  const attachDataHandler = useCallback((recorder: MediaRecorder) => {
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data.size > 0) {
        if (shouldForwardChunk(flowStateRef.current, isTTSPlayingRef.current)) {
          onChunkRef.current(event.data);
        }
      }
    };
  }, []);

  const startMediaRecorder = useCallback(
    (stream: MediaStream) => {
      const mimeType = mimeTypeRef.current || pickMimeType();
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = mediaRecorder;
      attachDataHandler(mediaRecorder);
      mediaRecorder.start(250);
    },
    [attachDataHandler],
  );

  const disposeCapture = useCallback(() => {
    captureGenerationRef.current += 1;
    startInFlightRef.current = null;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;

    gateRef.current?.dispose();
    gateRef.current = null;

    rawStreamRef.current?.getTracks().forEach((t) => t.stop());
    rawStreamRef.current = null;
  }, []);

  const refreshDeviceList = useCallback(async () => {
    const list = await listAudioInputDevices();
    setAudioInputs(list);
    return list;
  }, []);

  const openCapture = useCallback(
    async (deviceId: string | null | undefined, startRecorder: boolean) => {
      const generation = captureGenerationRef.current;
      const isStale = () => generation !== captureGenerationRef.current;

      const stream = await acquireInterviewMicrophone(
        deviceId ? { deviceId } : undefined,
      );
      if (isStale()) {
        stopStreamTracks(stream);
        throw new StaleCaptureError();
      }

      let gate: NoiseGatedStream;
      try {
        gate = await createNoiseGatedStream(stream);
      } catch (error) {
        // The raw stream is not owned by any ref yet — release it here.
        stopStreamTracks(stream);
        throw error;
      }
      if (isStale()) {
        gate.dispose();
        stopStreamTracks(stream);
        throw new StaleCaptureError();
      }
      rawStreamRef.current = stream;
      gateRef.current = gate;
      startLevelLoop();

      const list = await refreshDeviceList();
      // From here the refs own the capture, so a superseding disposeCapture
      // has already released it; only bail out.
      if (isStale()) throw new StaleCaptureError();
      const trackId = stream.getAudioTracks()[0]?.getSettings?.().deviceId;
      const preferred = trackId || deviceId || null;
      const resolved =
        resolvePreferredAudioInputId(list, preferred) ?? preferred;
      if (resolved) {
        setSelectedDeviceId(resolved);
        selectedDeviceIdRef.current = resolved;
        writePreferredAudioInputId(resolved);
      }

      mimeTypeRef.current = pickMimeType();
      if (startRecorder) {
        startMediaRecorder(gate.processedStream);
      }
    },
    [refreshDeviceList, startLevelLoop, startMediaRecorder],
  );

  /**
   * Idempotent: concurrent callers share one in-flight capture, and a call
   * while the mic is already open is a no-op. Two MediaRecorders on one
   * session interleave WebM segments and corrupt the STT stream.
   */
  const startRecording = useCallback((): Promise<void> => {
    if (startInFlightRef.current) return startInFlightRef.current;
    if (rawStreamRef.current && gateRef.current) return Promise.resolve();
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionDenied(true);
      return Promise.resolve();
    }

    const openWithFallback = async () => {
      try {
        const preferred = readPreferredAudioInputId();
        try {
          await openCapture(preferred, true);
        } catch (error) {
          if (
            preferred &&
            error instanceof DOMException &&
            (error.name === 'OverconstrainedError' ||
              error.name === 'NotFoundError')
          ) {
            await openCapture(null, true);
          } else {
            throw error;
          }
        }
        setPermissionDenied(false);
        sendingPausedRef.current = false;
        setIsRecording(true);
      } catch (error) {
        if (error instanceof StaleCaptureError) return;
        // A failure after openCapture stored the stream/gate (device list,
        // MediaRecorder construction) would leave the refs set and turn every
        // later startRecording into a no-op — release the half-open capture.
        disposeCapture();
        stopLevelLoop();
        setPermissionDenied(true);
      }
    };
    // Never rejects: every failure is mapped to state inside openWithFallback.
    const attempt = openWithFallback().finally(() => {
      if (startInFlightRef.current === attempt) {
        startInFlightRef.current = null;
      }
    });
    startInFlightRef.current = attempt;
    return attempt;
  }, [disposeCapture, openCapture, stopLevelLoop]);

  const pauseSending = useCallback(() => {
    sendingPausedRef.current = true;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
  }, []);

  const resumeSending = useCallback(() => {
    sendingPausedRef.current = false;
    const gate = gateRef.current;
    if (!gate || mediaRecorderRef.current) return;

    const mimeType = mimeTypeRef.current || pickMimeType();
    try {
      const mediaRecorder = new MediaRecorder(gate.processedStream, { mimeType });
      mediaRecorderRef.current = mediaRecorder;
      attachDataHandler(mediaRecorder);
      mediaRecorder.start(250);
    } catch (error) {
      console.warn('Failed to resume MediaRecorder after TTS:', error);
    }
  }, [attachDataHandler]);

  const restartSegment = useCallback(() => {
    if (sendingPausedRef.current || !gateRef.current) return;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      // The tail of the old segment is a header-less continuation the new
      // gateway stream cannot decode — drop it rather than send garbage.
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    resumeSending();
  }, [resumeSending]);

  const setAudioInputDevice = useCallback(
    async (deviceId: string): Promise<boolean> => {
      if (!deviceId || swapLockRef.current) return false;
      if (deviceId === selectedDeviceIdRef.current && gateRef.current) {
        writePreferredAudioInputId(deviceId);
        return true;
      }

      swapLockRef.current = true;
      const wasRecording = isRecording || !!rawStreamRef.current;
      const shouldResumeRecorder =
        wasRecording && !sendingPausedRef.current && !isTTSPlayingRef.current;

      try {
        // Clean teardown: stop recorder → dispose gate → new stream (no replaceTrack).
        disposeCapture();
        stopLevelLoop();

        await openCapture(deviceId, shouldResumeRecorder);
        setPermissionDenied(false);
        setSelectedDeviceId(deviceId);
        selectedDeviceIdRef.current = deviceId;
        writePreferredAudioInputId(deviceId);
        if (wasRecording) setIsRecording(true);
        return true;
      } catch (error) {
        // Superseded by stop/unmount mid-swap: nothing is held, not a failure.
        if (error instanceof StaleCaptureError) return false;
        // Capture already disposed — do not leave UI stuck in "recording".
        setPermissionDenied(true);
        setIsRecording(false);
        return false;
      } finally {
        swapLockRef.current = false;
      }
    },
    [disposeCapture, isRecording, openCapture, stopLevelLoop],
  );

  const stopRecording = useCallback(() => {
    stopLevelLoop();
    disposeCapture();
    sendingPausedRef.current = false;
    setIsRecording(false);
  }, [disposeCapture, stopLevelLoop]);

  // devicechange: if current mic vanishes, fall back and hotswap.
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.addEventListener) return;

    const onChange = () => {
      void (async () => {
        const list = await refreshDeviceList();
        const current = selectedDeviceIdRef.current;
        if (current && list.some((d) => d.deviceId === current)) return;

        const fallback = resolvePreferredAudioInputId(list, null);
        onDeviceLostRef.current?.(fallback);
        if (fallback && rawStreamRef.current) {
          await setAudioInputDevice(fallback);
        } else if (!fallback) {
          setSelectedDeviceId(null);
          selectedDeviceIdRef.current = null;
        } else {
          setSelectedDeviceId(fallback);
          selectedDeviceIdRef.current = fallback;
          writePreferredAudioInputId(fallback);
        }
      })();
    };

    media.addEventListener('devicechange', onChange);
    return () => media.removeEventListener('devicechange', onChange);
  }, [refreshDeviceList, setAudioInputDevice]);

  useEffect(() => {
    return () => {
      stopRecording();
    };
  }, [stopRecording]);

  return {
    startRecording,
    stopRecording,
    pauseSending,
    resumeSending,
    restartSegment,
    setAudioInputDevice,
    isRecording,
    permissionDenied,
    audioLevelSource: audioLevelStore,
    isClipping,
    audioInputs,
    selectedDeviceId,
  };
}
