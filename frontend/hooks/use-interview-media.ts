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
import { MediaUploadQueue } from '@/lib/interview/media-upload-queue';
import { createIndexedDbSpillStore } from '@/lib/interview/media-spill-store';

const TIMESLICE_MS = 10_000;
/**
 * Proctoring bitrates. Review playback does not need broadcast quality, and
 * every byte here competes with the live interview audio on the uplink.
 * (Previously 4 Mbps screen + 3.5 Mbps camera + 128 kbps audio.)
 */
export const SCREEN_BITRATE = 1_500_000;
export const CAMERA_BITRATE = 1_000_000;
export const CAMERA_AUDIO_BITRATE = 64_000;
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 400;

const PLAIN_WEBM = 'video/webm';
/** Prefer VP9 (cleaner timeslice boundaries) → VP8 → plain webm. */
const VIDEO_ONLY_MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  PLAIN_WEBM,
];
/**
 * A stream with an audio track needs a mime that names an audio codec too:
 * Firefox rejects `video/webm;codecs=vp8` for a stream carrying audio
 * ("An audio track cannot be recorded"). The backend accepts webm only.
 */
const AUDIO_VIDEO_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  PLAIN_WEBM,
];

export function pickRecorderMimeType(hasAudio: boolean): string {
  const candidates = hasAudio
    ? AUDIO_VIDEO_MIME_CANDIDATES
    : VIDEO_ONLY_MIME_CANDIDATES;
  for (const mime of candidates) {
    if (
      typeof MediaRecorder !== 'undefined' &&
      MediaRecorder.isTypeSupported(mime)
    ) {
      return mime;
    }
  }
  return PLAIN_WEBM;
}

function isNotSupportedError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'NotSupportedError'
  );
}

interface RecorderBitrates {
  videoBitsPerSecond: number;
  audioBitsPerSecond?: number;
}

/**
 * Creates and starts a recorder for `stream`. `isTypeSupported` can claim a
 * codec the encoder then refuses at construction/start time, so a
 * NotSupportedError is retried once with codec-less `video/webm`.
 */
export function startStreamRecorder(
  stream: MediaStream,
  bitrates: RecorderBitrates,
  onData: (event: BlobEvent) => void,
  timesliceMs: number,
): MediaRecorder {
  const hasAudio = (stream.getAudioTracks?.() ?? []).length > 0;
  const preferred = pickRecorderMimeType(hasAudio);
  const create = (mimeType: string): MediaRecorder => {
    const recorder = new MediaRecorder(stream, { mimeType, ...bitrates });
    recorder.ondataavailable = onData;
    recorder.start(timesliceMs);
    return recorder;
  };
  try {
    return create(preferred);
  } catch (error) {
    if (preferred === PLAIN_WEBM || !isNotSupportedError(error)) throw error;
    return create(PLAIN_WEBM);
  }
}

interface UseInterviewMediaOptions {
  sessionId: string;
  questionIndex: number;
  onError?: (message: string) => void;
}

interface MediaChunkMeta {
  sessionId: string;
  questionIndex: number;
  mediaType: InterviewMediaType;
  chunkIndex: number;
}

function stopStreamTracks(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // already stopped
    }
  });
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
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const chunkCounters = useRef({ camera: 0, screen: 0 });
  const uploadQueueRef = useRef<MediaUploadQueue<MediaChunkMeta> | null>(null);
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
  }, [sessionId]);

  /** Returns true once reserve -> PUT -> verify all succeeded. */
  const uploadChunk = useCallback(
    async (blob: Blob, meta: MediaChunkMeta): Promise<boolean> => {
      const { sessionId: sid, questionIndex: qIdx, mediaType, chunkIndex } = meta;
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
          return true;
        } catch {
          attempt += 1;
          if (attempt > MAX_RETRIES) {
            // The queue keeps the bytes (memory or IndexedDB) for a retry.
            onErrorRef.current?.(
              `Failed to upload ${mediaType} chunk ${chunkIndex}`,
            );
            return false;
          }
          await new Promise<void>((resolve) =>
            window.setTimeout(resolve, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)),
          );
        }
      }
      return false;
    },
    [],
  );

  const getUploadQueue = useCallback((): MediaUploadQueue<MediaChunkMeta> => {
    if (!uploadQueueRef.current) {
      uploadQueueRef.current = new MediaUploadQueue<MediaChunkMeta>({
        upload: uploadChunk,
        spill: createIndexedDbSpillStore(),
        onDrop: (meta) => {
          onErrorRef.current?.(
            `Recording backlog too large: dropped ${meta.mediaType} chunk ${meta.chunkIndex}`,
          );
        },
      });
    }
    return uploadQueueRef.current;
  }, [uploadChunk]);

  const handleChunk = useCallback(
    (mediaType: InterviewMediaType) => (event: BlobEvent) => {
      if (!event.data || event.data.size === 0) return;
      const key = mediaType === 'video' ? 'camera' : 'screen';
      const idx = chunkCounters.current[key];
      chunkCounters.current[key] = idx + 1;
      const sid = sessionIdRef.current;
      // Stamp session/question at capture time: with a backlog, upload time
      // can lag the question the chunk was actually recorded during.
      getUploadQueue().enqueue(
        `${sid}:${mediaType}:${idx}`,
        {
          sessionId: sid,
          questionIndex: questionIndexRef.current,
          mediaType,
          chunkIndex: idx,
        },
        event.data,
      );
    },
    [getUploadQueue],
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

    let screen: MediaStream;
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { max: 1920 },
          height: { max: 1080 },
          frameRate: { ideal: 24 },
        },
        audio: false,
      });
    } catch (error) {
      // Share cancelled/denied: the camera is not owned by any ref yet, so
      // release it here or its light stays on until the tab closes.
      stopStreamTracks(camera);
      throw error;
    }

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

    cameraStreamRef.current = camera;
    screenStreamRef.current = screen;
    setCameraStream(camera);
    setScreenStream(screen);

    let camRec: MediaRecorder | null = null;
    let scrRec: MediaRecorder;
    try {
      camRec = startStreamRecorder(
        camera,
        {
          videoBitsPerSecond: CAMERA_BITRATE,
          audioBitsPerSecond: CAMERA_AUDIO_BITRATE,
        },
        handleChunk('video'),
        TIMESLICE_MS,
      );
      scrRec = startStreamRecorder(
        screen,
        { videoBitsPerSecond: SCREEN_BITRATE },
        handleChunk('screen'),
        TIMESLICE_MS,
      );
    } catch (error) {
      // Recording could not start: release devices instead of leaving the
      // camera light on behind an error screen.
      if (camRec && camRec.state !== 'inactive') {
        try {
          camRec.stop();
        } catch {
          // ignore
        }
      }
      stopStreamTracks(camera);
      stopStreamTracks(screen);
      cameraStreamRef.current = null;
      screenStreamRef.current = null;
      setCameraStream(null);
      setScreenStream(null);
      throw error;
    }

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

    // Release camera/screen right away (camera light off); the recorded bytes
    // are already in the upload queue.
    stopStreamTracks(cameraStreamRef.current);
    stopStreamTracks(screenStreamRef.current);
    cameraStreamRef.current = null;
    screenStreamRef.current = null;
    setIsRecording(false);

    await uploadQueueRef.current?.drain();
  }, []);

  const finalizeManifest = useCallback(async () => {
    const queue = uploadQueueRef.current;
    if (queue) {
      await queue.drain();
      // Failed chunks stay in memory/IndexedDB until the manifest is
      // accepted. A transient outage after recording therefore retries the
      // original bytes instead of finalizing a recording with holes.
      if (queue.failedCount > 0) {
        queue.retryFailed();
        await queue.drain();
      }
      if (queue.failedCount > 0) {
        throw new Error(
          `Cannot finalize interview media: ${queue.failedCount} chunk upload(s) failed`,
        );
      }
    }
    await finalizeInterviewMedia({
      sessionId: sessionIdRef.current,
      questionIndex: questionIndexRef.current,
    });
  }, []);

  // Unmount (navigation, error boundary): stop both recorders, which flushes
  // their last timeslice into the upload queue (it keeps draining in the
  // background), and release every track so the camera light turns off.
  useEffect(() => {
    return () => {
      for (const recorder of [cameraRecorderRef.current, screenRecorderRef.current]) {
        if (recorder && recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // ignore
          }
        }
      }
      cameraRecorderRef.current = null;
      screenRecorderRef.current = null;
      stopStreamTracks(cameraStreamRef.current);
      stopStreamTracks(screenStreamRef.current);
      cameraStreamRef.current = null;
      screenStreamRef.current = null;
    };
  }, []);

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
