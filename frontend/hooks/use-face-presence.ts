'use client';

/**
 * Edge vision soft-nudge hook: MediaPipe Face Landmarker in a Web Worker @ 3–5 FPS.
 * Soft technical-support toasts only — never hard interrupt / "cheat detected".
 */

import { useEffect, useRef } from 'react';
import { showToast } from '@/components/toast-stack';
import { recordInterviewSignal } from '@/features/interviews/api';

const SAMPLE_INTERVAL_MS = 250; // ~4 FPS
const DETECTION_MAX_WIDTH = 320;
const DEBOUNCE_MS = 2500;
const FLUSH_SIGNALS_MS = 30_000;

export type FacePresenceLocale = 'en' | 'vi';

const TOAST_COPY: Record<
  FacePresenceLocale,
  { multiple: string; framing: string }
> = {
  en: {
    multiple:
      'Multiple faces detected. Please sit alone in front of the camera — only one person should be visible during the interview.',
    framing:
      'Your face is missing or off-center. Please face the camera directly so the interview can continue.',
  },
  vi: {
    multiple:
      'Phát hiện thêm khuôn mặt trên camera. Vui lòng ngồi một mình trước máy quay — chỉ một người được xuất hiện trong buổi phỏng vấn.',
    framing:
      'Không thấy khuôn mặt hoặc góc camera bị lệch. Vui lòng nhìn thẳng vào camera để tiếp tục phỏng vấn.',
  },
};

export interface FacePresenceTelemetry {
  totalSamples: number;
  facePresentSamples: number;
  lookingAwayMs: number;
  multipleFacesEvents: number;
  faceMissingEvents: number;
}

interface UseFacePresenceOptions {
  sessionId: string;
  cameraStream: MediaStream | null;
  enabled: boolean;
  questionIndex?: number;
  locale?: FacePresenceLocale;
}

export function useFacePresence({
  sessionId,
  cameraStream,
  enabled,
  questionIndex = 0,
  locale = 'en',
}: UseFacePresenceOptions): void {
  const telemetryRef = useRef<FacePresenceTelemetry>({
    totalSamples: 0,
    facePresentSamples: 0,
    lookingAwayMs: 0,
    multipleFacesEvents: 0,
    faceMissingEvents: 0,
  });
  const multipleSinceRef = useRef<number | null>(null);
  const missingSinceRef = useRef<number | null>(null);
  const gazeSinceRef = useRef<number | null>(null);
  const lastToastAtRef = useRef<Record<string, number>>({});
  const questionIndexRef = useRef(questionIndex);

  useEffect(() => {
    questionIndexRef.current = questionIndex;
  }, [questionIndex]);

  useEffect(() => {
    if (!enabled || !cameraStream || !sessionId) return;

    let cancelled = false;
    let worker: Worker | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let flushId: ReturnType<typeof setInterval> | null = null;
    let video: HTMLVideoElement | null = null;
    let ready = false;
    let inFlightRequestId: number | null = null;
    let nextRequestId = 0;

    const copy = TOAST_COPY[locale] ?? TOAST_COPY.en;

    const softToast = (key: string, message: string) => {
      const now = Date.now();
      if (now - (lastToastAtRef.current[key] ?? 0) < 12_000) return;
      lastToastAtRef.current[key] = now;
      showToast(message, 'warning', 5000);
    };

    const flushSignals = async () => {
      const t = telemetryRef.current;
      if (t.totalSamples === 0) return;
      const faceInFrameRatio = t.facePresentSamples / t.totalSamples;
      const payloads: Array<{ signal_type: string; value_json: Record<string, unknown> }> =
        [
          {
            signal_type: 'face_in_frame_ratio',
            value_json: { ratio: Number(faceInFrameRatio.toFixed(4)) },
          },
          {
            signal_type: 'looking_away_ms',
            value_json: { ms: t.lookingAwayMs },
          },
          {
            signal_type: 'multiple_faces_events',
            value_json: { count: t.multipleFacesEvents },
          },
          {
            signal_type: 'face_missing_events',
            value_json: { count: t.faceMissingEvents },
          },
        ];
      for (const body of payloads) {
        try {
          await recordInterviewSignal({
            sessionId,
            questionIndex: questionIndexRef.current,
            signalType: body.signal_type,
            value: body.value_json,
          });
        } catch {
          // Soft telemetry — never disrupt the interview.
        }
      }
    };

    const onResult = (numFaces: number, isGazeDeviated: boolean) => {
      const now = Date.now();
      const t = telemetryRef.current;
      t.totalSamples += 1;
      if (numFaces >= 1) t.facePresentSamples += 1;

      if (numFaces > 1) {
        if (multipleSinceRef.current == null) multipleSinceRef.current = now;
        else if (now - multipleSinceRef.current >= DEBOUNCE_MS) {
          t.multipleFacesEvents += 1;
          softToast('multiple', copy.multiple);
          multipleSinceRef.current = now;
        }
      } else {
        multipleSinceRef.current = null;
      }

      if (numFaces === 0) {
        if (missingSinceRef.current == null) missingSinceRef.current = now;
        else if (now - missingSinceRef.current >= DEBOUNCE_MS) {
          t.faceMissingEvents += 1;
          softToast('framing', copy.framing);
          missingSinceRef.current = now;
        }
      } else {
        missingSinceRef.current = null;
      }

      if (numFaces === 1 && isGazeDeviated) {
        if (gazeSinceRef.current == null) gazeSinceRef.current = now;
        else {
          t.lookingAwayMs += SAMPLE_INTERVAL_MS;
          if (now - gazeSinceRef.current >= DEBOUNCE_MS) {
            softToast('framing', copy.framing);
            gazeSinceRef.current = now;
          }
        }
      } else {
        gazeSinceRef.current = null;
      }
    };

    try {
      worker = new Worker(
        new URL('../workers/face-presence.worker.ts', import.meta.url),
        { type: 'module' },
      );
    } catch {
      return;
    }

    const releaseDetectionSlot = (requestId: number): boolean => {
      if (inFlightRequestId !== requestId) return false;
      inFlightRequestId = null;
      return true;
    };

    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'READY') {
        ready = true;
        return;
      }
      if (msg.type === 'DISABLED_AIR_GAPPED') {
        ready = false;
        console.warn(
          '[FacePresence] Vision disabled (air-gapped): local /models/wasm and CDN both failed.',
          msg.error,
        );
        return;
      }
      if (msg.type === 'ERROR') {
        if (typeof msg.requestId === 'number') {
          releaseDetectionSlot(msg.requestId);
          return;
        }
        ready = false;
        return;
      }
      if (msg.type === 'RESULT' && msg.payload) {
        if (!releaseDetectionSlot(Number(msg.payload.requestId))) return;
        onResult(
          Number(msg.payload.numFaces ?? 0),
          Boolean(msg.payload.isGazeDeviated),
        );
      }
    };

    worker.onerror = () => {
      ready = false;
      inFlightRequestId = null;
    };

    worker.postMessage({ type: 'INIT' });

    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = cameraStream;
    void video.play().catch(() => undefined);

    intervalId = setInterval(() => {
      if (cancelled || !ready || !worker || !video) return;
      if (video.readyState < 2) return;
      // Single-flight backpressure: never queue a second frame while MediaPipe
      // is still handling the previous one in the worker.
      if (inFlightRequestId !== null) return;
      try {
        const sourceWidth = video.videoWidth;
        const sourceHeight = video.videoHeight;
        if (sourceWidth <= 0 || sourceHeight <= 0) return;
        const scale = Math.min(1, DETECTION_MAX_WIDTH / sourceWidth);
        const resizeWidth = Math.max(1, Math.round(sourceWidth * scale));
        const resizeHeight = Math.max(1, Math.round(sourceHeight * scale));
        const requestId = ++nextRequestId;
        inFlightRequestId = requestId;
        const bitmapPromise = createImageBitmap(video, {
          resizeWidth,
          resizeHeight,
          resizeQuality: 'low',
        });
        void bitmapPromise
          .then((bitmap) => {
            if (cancelled || !worker) {
              bitmap.close();
              releaseDetectionSlot(requestId);
              return;
            }
            worker.postMessage(
              {
                type: 'DETECT',
                requestId,
                frame: bitmap,
                timestamp: Date.now(),
              },
              [bitmap],
            );
          })
          .catch(() => {
            releaseDetectionSlot(requestId);
          });
      } catch {
        inFlightRequestId = null;
      }
    }, SAMPLE_INTERVAL_MS);

    flushId = setInterval(() => {
      void flushSignals();
    }, FLUSH_SIGNALS_MS);

    return () => {
      cancelled = true;
      inFlightRequestId = null;
      if (intervalId) clearInterval(intervalId);
      if (flushId) clearInterval(flushId);
      void flushSignals();
      worker?.terminate();
      if (video) {
        video.srcObject = null;
        video = null;
      }
    };
  }, [enabled, cameraStream, sessionId, locale]);
}
