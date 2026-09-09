'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { INTERVIEW_AUDIO_CONSTRAINTS } from '@/lib/media-constraints';
import {
  finalizeInterviewMedia,
  reserveInterviewMediaChunk,
  uploadInterviewMediaChunk,
  verifyInterviewMediaChunk,
} from '@/features/interviews/api';
import type { InterviewMediaType } from '@/features/interviews/types';

const TIMESLICE_MS = 10_000;
const SCREEN_BITRATE = 4_000_000;
const CAMERA_BITRATE = 3_500_000;
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 400;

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

interface UseInterviewMediaOptions {
  sessionId: string;
  questionIndex: number;
  onError?: (message: string) => void;
}

interface PendingMediaUpload {
  blob: Blob;
  mediaType: InterviewMediaType;
  chunkIndex: number;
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

  const cameraRecorderRef = useRef<MediaRecorder | null>(null);
  const screenRecorderRef = useRef<MediaRecorder | null>(null);
  const chunkCounters = useRef({ camera: 0, screen: 0 });
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const failedUploadsRef = useRef(new Map<string, PendingMediaUpload>());
  const questionIndexRef = useRef(questionIndex);
  const onErrorRef = useRef(onError);
  const sessionIdRef = useRef(sessionId);

  useEffect(() => {
    questionIndexRef.current = questionIndex;
    onErrorRef.current = onError;
    sessionIdRef.current = sessionId;
  }, [onError, questionIndex, sessionId]);

  // Chunk indexes must be monotonic for the whole session. A pause creates a
  // new MediaRecorder, but resetting to zero makes the offline renderer weave
  // the resumed chunks between the earlier recording.
  useEffect(() => {
    chunkCounters.current = { camera: 0, screen: 0 };
    uploadQueueRef.current = Promise.resolve();
    failedUploadsRef.current.clear();
  }, [sessionId]);

  const enqueueUpload = useCallback((task: () => Promise<void>) => {
    uploadQueueRef.current = uploadQueueRef.current.then(task);
  }, []);

  const uploadChunk = useCallback(
    async (blob: Blob, mediaType: InterviewMediaType, chunkIndex: number) => {
      const sid = sessionIdRef.current;
      const qIdx = questionIndexRef.current;
      let attempt = 0;
      while (attempt <= MAX_RETRIES) {
        try {
          const reservation = await reserveInterviewMediaChunk({
            sessionId: sid,
            mediaType,
            questionIndex: qIdx,
            chunkIndex,
            contentType: 'video/webm',
          });
          await uploadInterviewMediaChunk(
            reservation.upload_url,
            blob,
            'video/webm',
          );
          await verifyInterviewMediaChunk({
            sessionId: sid,
            reservationId: reservation.reservation_id,
            byteSize: blob.size,
          });
          failedUploadsRef.current.delete(`${mediaType}:${chunkIndex}`);
          return;
        } catch {
          attempt += 1;
          if (attempt > MAX_RETRIES) {
            const message = `Failed to upload ${mediaType} chunk ${chunkIndex}`;
            failedUploadsRef.current.set(`${mediaType}:${chunkIndex}`, {
              blob,
              mediaType,
              chunkIndex,
            });
            onErrorRef.current?.(message);
            return;
          }
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)),
          );
        }
      }
    },
    [],
  );

  const handleChunk = useCallback(
    (mediaType: InterviewMediaType) => (event: BlobEvent) => {
      if (!event.data || event.data.size === 0) return;
      const key = mediaType === 'video' ? 'camera' : 'screen';
      const idx = chunkCounters.current[key];
      chunkCounters.current[key] = idx + 1;
      enqueueUpload(() => uploadChunk(event.data, mediaType, idx));
    },
    [enqueueUpload, uploadChunk],
  );

  const startRecording = useCallback(async (): Promise<{
    camera: MediaStream;
    screen: MediaStream;
  }> => {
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
  }, [handleChunk]);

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
    // Keep failed blobs in memory until the manifest is accepted. A transient
    // outage after recording therefore retries the original bytes instead of
    // silently finalizing a recording with holes.
    for (const failed of [...failedUploadsRef.current.values()]) {
      await uploadChunk(failed.blob, failed.mediaType, failed.chunkIndex);
    }
    if (failedUploadsRef.current.size > 0) {
      throw new Error(
        `Cannot finalize interview media: ${failedUploadsRef.current.size} chunk upload(s) failed`,
      );
    }
    await finalizeInterviewMedia({
      sessionId: sessionIdRef.current,
      questionIndex: questionIndexRef.current,
    });
  }, [uploadChunk]);

  return {
    cameraStream,
    screenStream,
    isRecording,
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
