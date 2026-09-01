'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { INTERVIEW_AUDIO_CONSTRAINTS } from '@/lib/media-constraints';

const TIMESLICE_MS = 10_000;
const SCREEN_BITRATE = 4_000_000;
const CAMERA_BITRATE = 3_500_000;
const MAX_RETRIES = 2;

/** Prefer VP9 (cleaner timeslice boundaries) → VP8 → plain webm. */
function pickRecorderMimeType(): string {
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of candidates) {
    if (
      typeof MediaRecorder !== 'undefined' &&
      MediaRecorder.isTypeSupported(mime)
    ) {
      return mime;
    }
  }
  return 'video/webm';
}

export interface InterviewMediaState {
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  isRecording: boolean;
  error: string | null;
}

interface UseInterviewMediaOptions {
  sessionId: string;
  questionIndex: number;
  onError?: (message: string) => void;
}

function waitForRecorderStop(rec: MediaRecorder | null): Promise<void> {
  if (!rec || rec.state === 'inactive') return Promise.resolve();
  return new Promise((resolve) => {
    rec.addEventListener('stop', () => resolve(), { once: true });
    try {
      rec.stop();
    } catch {
      resolve();
    }
  });
}

export function useInterviewMedia({
  sessionId,
  questionIndex,
  onError,
}: UseInterviewMediaOptions) {
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cameraRecorderRef = useRef<MediaRecorder | null>(null);
  const screenRecorderRef = useRef<MediaRecorder | null>(null);
  const chunkCounters = useRef({ camera: 0, screen: 0 });
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const questionIndexRef = useRef(questionIndex);
  const onErrorRef = useRef(onError);
  const sessionIdRef = useRef(sessionId);

  useEffect(() => {
    questionIndexRef.current = questionIndex;
    onErrorRef.current = onError;
    sessionIdRef.current = sessionId;
  }, [onError, questionIndex, sessionId]);

  const enqueueUpload = useCallback((task: () => Promise<void>) => {
    uploadQueueRef.current = uploadQueueRef.current.then(task).catch(() => {});
  }, []);

  const uploadChunk = useCallback(
    async (blob: Blob, mediaType: 'video' | 'screen', chunkIndex: number) => {
      const sid = sessionIdRef.current;
      const qIdx = questionIndexRef.current;
      let attempt = 0;
      while (attempt <= MAX_RETRIES) {
        try {
          const reserveRes = await apiFetch(
            `/media/sessions/${sid}/reserve-chunk`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                media_type: mediaType,
                question_index: qIdx,
                chunk_index: chunkIndex,
                content_type: 'video/webm',
              }),
            },
          );
          if (!reserveRes.ok) throw new Error('Failed to reserve chunk');
          const { reservation_id, upload_url } = await reserveRes.json();

          const putRes = await fetch(upload_url, {
            method: 'PUT',
            body: blob,
            headers: { 'Content-Type': 'video/webm' },
          });
          if (!putRes.ok) throw new Error('PUT failed');

          await apiFetch(`/media/sessions/${sid}/verify-chunk`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reservation_id,
              byte_size: blob.size,
            }),
          });
          return;
        } catch {
          attempt += 1;
          if (attempt > MAX_RETRIES) {
            onErrorRef.current?.(
              `Failed to upload ${mediaType} chunk ${chunkIndex}`,
            );
          }
        }
      }
    },
    [],
  );

  const handleChunk =
    (mediaType: 'video' | 'screen') => (event: BlobEvent) => {
      if (!event.data || event.data.size === 0) return;
      const key = mediaType === 'video' ? 'camera' : 'screen';
      const idx = chunkCounters.current[key];
      chunkCounters.current[key] = idx + 1;
      enqueueUpload(() => uploadChunk(event.data, mediaType, idx));
    };

  const startRecording = useCallback(async (): Promise<{
    camera: MediaStream;
    screen: MediaStream;
  }> => {
    setError(null);
    chunkCounters.current = { camera: 0, screen: 0 };

    const camera = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24 },
      },
      audio: INTERVIEW_AUDIO_CONSTRAINTS,
    });

    const screen = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { max: 1920 },
        height: { max: 1080 },
        frameRate: { ideal: 24 },
      },
      audio: false,
    });

    const screenTrack = screen.getVideoTracks()[0];
    const settings = screenTrack?.getSettings?.() ?? {};
    if (settings.displaySurface && settings.displaySurface !== 'monitor') {
      camera.getTracks().forEach((t) => t.stop());
      screen.getTracks().forEach((t) => t.stop());
      throw new Error('ENTIRE_SCREEN_REQUIRED');
    }

    try {
      await screenTrack.applyConstraints({
        width: { max: 1920 },
        height: { max: 1080 },
        frameRate: { ideal: 24 },
      });
    } catch {
      // best-effort
    }

    setCameraStream(camera);
    setScreenStream(screen);

    const mimeType = pickRecorderMimeType();
    const camRec = new MediaRecorder(camera, {
      mimeType,
      videoBitsPerSecond: CAMERA_BITRATE,
      audioBitsPerSecond: 128_000,
    });
    const scrRec = new MediaRecorder(screen, {
      mimeType,
      videoBitsPerSecond: SCREEN_BITRATE,
    });

    camRec.ondataavailable = handleChunk('video');
    scrRec.ondataavailable = handleChunk('screen');

    camRec.start(TIMESLICE_MS);
    scrRec.start(TIMESLICE_MS);

    cameraRecorderRef.current = camRec;
    screenRecorderRef.current = scrRec;
    setIsRecording(true);

    return { camera, screen };
  }, [enqueueUpload, uploadChunk]);

  const stopRecording = useCallback(async () => {
    const camRec = cameraRecorderRef.current;
    const scrRec = screenRecorderRef.current;

    // Wait for MediaRecorder `stop` so the final timeslice is emitted into
    // ondataavailable before we drain the upload queue / kill tracks.
    await Promise.all([waitForRecorderStop(camRec), waitForRecorderStop(scrRec)]);
    cameraRecorderRef.current = null;
    screenRecorderRef.current = null;

    // Yield so final dataavailable handlers can enqueue uploads.
    await new Promise<void>((r) => setTimeout(r, 0));
    await uploadQueueRef.current;

    cameraStream?.getTracks().forEach((t) => t.stop());
    screenStream?.getTracks().forEach((t) => t.stop());
    setIsRecording(false);
  }, [cameraStream, screenStream]);

  const finalizeManifest = useCallback(async () => {
    await uploadQueueRef.current;
    await apiFetch(`/media/sessions/${sessionIdRef.current}/finalize-manifest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chunks: [],
        summary: { question_index: questionIndexRef.current },
      }),
    });
  }, []);

  return {
    cameraStream,
    screenStream,
    isRecording,
    error,
    startRecording,
    stopRecording,
    finalizeManifest,
  };
}

export function isMacOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
}

export async function testScreenShare(): Promise<string | null> {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });
    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() ?? {};

    if (!track || track.readyState !== 'live') {
      stream.getTracks().forEach((t) => t.stop());
      return isMacOS() ? 'MAC_SCREEN_PERMISSION' : 'SCREEN_EMPTY';
    }

    if (settings.displaySurface && settings.displaySurface !== 'monitor') {
      stream.getTracks().forEach((t) => t.stop());
      return 'WRONG_SURFACE';
    }

    stream.getTracks().forEach((t) => t.stop());
    return null;
  } catch (e) {
    const err = e as DOMException;
    if (err.name === 'NotAllowedError') {
      return isMacOS() ? 'MAC_SCREEN_PERMISSION' : 'NOT_ALLOWED';
    }
    return 'UNKNOWN';
  }
}
