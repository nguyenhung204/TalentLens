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
import type { CaptureFlag } from '@/lib/browser-capabilities';
import {
  resolveChunkContentType,
  startStreamRecorder,
} from '@/lib/proctoring/media-recorder';
import { classifyDisplaySurface } from '@/lib/proctoring/screen-share';

// Re-exported: existing callers/tests import these from the hook module.
export {
  pickRecorderMimeType,
  startStreamRecorder,
} from '@/lib/proctoring/media-recorder';
export { testScreenShare } from '@/lib/proctoring/screen-share';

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

const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  video: {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 24 },
  },
  audio: INTERVIEW_AUDIO_CONSTRAINTS,
};
const SCREEN_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { max: 1920 },
  height: { max: 1080 },
  frameRate: { ideal: 24 },
};

/** Thrown when the campaign requires screen recording and the browser cannot share (iOS/iPadOS). */
export const SCREEN_CAPTURE_UNSUPPORTED = 'SCREEN_CAPTURE_UNSUPPORTED';
/** Thrown when a window/tab was shared instead of the entire screen. */
export const ENTIRE_SCREEN_REQUIRED = 'ENTIRE_SCREEN_REQUIRED';

/** Camera + (optional) screen streams acquired but not recording yet. */
export interface AcquiredMedia {
  camera: MediaStream;
  screen: MediaStream | null;
  /** Reduced-proctoring flags to record once recording starts. */
  flags: CaptureFlag[];
}

interface UseInterviewMediaOptions {
  sessionId: string;
  questionIndex: number;
  onError?: (message: string) => void;
  /** Campaign requires screen recording (default true, the safe side). */
  screenRequired?: boolean;
  /** Session capture flags for HR (screen_capture_unavailable, screen_surface_unverified). */
  onCaptureFlag?: (flag: CaptureFlag) => void;
}

interface MediaChunkMeta {
  sessionId: string;
  questionIndex: number;
  mediaType: InterviewMediaType;
  chunkIndex: number;
  /** Container the recorder really produced (webm or mp4 + codecs). */
  contentType: string;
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

export function releaseAcquiredMedia(media: AcquiredMedia | null | undefined): void {
  if (!media) return;
  stopStreamTracks(media.camera);
  stopStreamTracks(media.screen);
}

/**
 * Opens screen share and camera. `getDisplayMedia` is invoked synchronously,
 * before anything is awaited, so it runs inside the click's user activation
 * (Safari rejects it otherwise); the camera prompt runs in parallel.
 */
export function acquireInterviewStreams(screenRequired = true): Promise<AcquiredMedia> {
  const devices = navigator.mediaDevices;
  const canShare = !!devices && typeof devices.getDisplayMedia === 'function';
  if (!canShare && screenRequired) {
    return Promise.reject(new Error(SCREEN_CAPTURE_UNSUPPORTED));
  }
  let screenPromise: Promise<MediaStream | null>;
  try {
    screenPromise = canShare
      ? devices.getDisplayMedia({ video: SCREEN_VIDEO_CONSTRAINTS, audio: false })
      : Promise.resolve(null);
  } catch (error) {
    screenPromise = Promise.reject(error);
  }
  let cameraPromise: Promise<MediaStream>;
  try {
    cameraPromise = devices.getUserMedia(CAMERA_CONSTRAINTS);
  } catch (error) {
    cameraPromise = Promise.reject(error);
  }
  return Promise.allSettled([screenPromise, cameraPromise]).then(([screenRes, cameraRes]) => {
    if (screenRes.status === 'rejected' || cameraRes.status === 'rejected') {
      // Release whichever side was granted, or its light stays on.
      if (screenRes.status === 'fulfilled') stopStreamTracks(screenRes.value);
      if (cameraRes.status === 'fulfilled') stopStreamTracks(cameraRes.value);
      throw screenRes.status === 'rejected'
        ? screenRes.reason
        : (cameraRes as PromiseRejectedResult).reason;
    }
    const camera = cameraRes.value;
    const screen = screenRes.value;
    const flags: CaptureFlag[] = [];
    if (!screen) {
      flags.push('screen_capture_unavailable');
      return { camera, screen, flags };
    }
    const surface = classifyDisplaySurface(screen.getVideoTracks()[0]);
    if (surface === 'wrong_surface') {
      stopStreamTracks(camera);
      stopStreamTracks(screen);
      throw new Error(ENTIRE_SCREEN_REQUIRED);
    }
    if (surface === 'unverified') flags.push('screen_surface_unverified');
    return { camera, screen, flags };
  });
}

export function useInterviewMedia({
  sessionId,
  questionIndex,
  onError,
  screenRequired = true,
  onCaptureFlag,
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
  const onCaptureFlagRef = useRef(onCaptureFlag);
  const sessionIdRef = useRef(sessionId);
  const screenRequiredRef = useRef(screenRequired);

  useEffect(() => {
    questionIndexRef.current = questionIndex;
    onErrorRef.current = onError;
    onCaptureFlagRef.current = onCaptureFlag;
    sessionIdRef.current = sessionId;
    screenRequiredRef.current = screenRequired;
  }, [onError, onCaptureFlag, questionIndex, sessionId, screenRequired]);

  // Chunk indexes must be monotonic for the whole session. A pause creates a
  // new MediaRecorder, but resetting to zero makes the offline renderer weave
  // the resumed chunks between the earlier recording.
  useEffect(() => {
    chunkCounters.current = { camera: 0, screen: 0 };
  }, [sessionId]);

  /** Returns true once reserve -> PUT -> verify all succeeded. */
  const uploadChunk = useCallback(
    async (blob: Blob, meta: MediaChunkMeta): Promise<boolean> => {
      const { sessionId: sid, questionIndex: qIdx, mediaType, chunkIndex, contentType } = meta;
      let attempt = 0;
      while (attempt <= MAX_RETRIES) {
        try {
          const reservation = await reserveInterviewMediaChunk({
            sessionId: sid,
            mediaType,
            questionIndex: qIdx,
            chunkIndex,
            contentType,
          });
          await uploadInterviewMediaChunk(reservation.upload_url, blob, contentType);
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
      const recorder = event.target as MediaRecorder | null;
      const contentType = resolveChunkContentType(recorder?.mimeType, event.data.type);
      // Stamp session/question at capture time: with a backlog, upload time
      // can lag the question the chunk was actually recorded during.
      getUploadQueue().enqueue(
        `${sid}:${mediaType}:${idx}`,
        {
          sessionId: sid,
          questionIndex: questionIndexRef.current,
          mediaType,
          chunkIndex: idx,
          contentType,
        },
        event.data,
      );
    },
    [getUploadQueue],
  );

  /** Start the share/camera prompts now (call from the click handler, before any await). */
  const acquireStreams = useCallback(
    (): Promise<AcquiredMedia> => acquireInterviewStreams(screenRequiredRef.current),
    [],
  );

  const startRecording = useCallback(async (
    acquired?: Promise<AcquiredMedia> | AcquiredMedia,
  ): Promise<{
    camera: MediaStream;
    screen: MediaStream | null;
  }> => {
    const { camera, screen, flags } = await (acquired ??
      acquireInterviewStreams(screenRequiredRef.current));
    const screenTrack = screen?.getVideoTracks()[0];
    if (screenTrack) {
      try {
        await screenTrack.applyConstraints(SCREEN_VIDEO_CONSTRAINTS);
      } catch {
        // best-effort
      }
    }

    cameraStreamRef.current = camera;
    screenStreamRef.current = screen;
    setCameraStream(camera);
    setScreenStream(screen);

    let camRec: MediaRecorder | null = null;
    let scrRec: MediaRecorder | null = null;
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
      scrRec = screen
        ? startStreamRecorder(
            screen,
            { videoBitsPerSecond: SCREEN_BITRATE },
            handleChunk('screen'),
            TIMESLICE_MS,
          )
        : null;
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
    for (const flag of flags) onCaptureFlagRef.current?.(flag);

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
    acquireStreams,
    releaseStreams: releaseAcquiredMedia,
    startRecording,
    stopRecording,
    finalizeManifest,
  };
}
