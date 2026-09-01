'use client';

/**
 * Edge vision soft-nudge hook: MediaPipe Face Landmarker in a Web Worker @ 3–5 FPS.
 * Soft technical-support toasts only — never hard interrupt / "cheat detected".
 */

import { useEffect, useRef } from 'react';
import { showToast } from '@/components/toast-stack';
import { apiFetch } from '@/lib/api-client';

const SAMPLE_INTERVAL_MS = 250; // ~4 FPS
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
    let processingBitmap = false;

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
          await apiFetch(`/media/sessions/${sessionId}/signals`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              question_index: questionIndexRef.current,
              ...body,
            }),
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
        ready = false;
        return;
      }
      if (msg.type === 'RESULT' && msg.payload) {
        onResult(
          Number(msg.payload.numFaces ?? 0),
          Boolean(msg.payload.isGazeDeviated),
        );
      }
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
      // Backpressure: skip frames while a previous bitmap is still in flight.
      if (processingBitmap) return;
      try {
        processingBitmap = true;
        const bitmapPromise = createImageBitmap(video);
        void bitmapPromise
          .then((bitmap) => {
            if (cancelled || !worker) {
              bitmap.close();
              processingBitmap = false;
              return;
            }
            worker.postMessage(
              { type: 'DETECT', frame: bitmap, timestamp: Date.now() },
              [bitmap],
            );
            // Release latch after transfer; worker owns the bitmap.
            processingBitmap = false;
          })
          .catch(() => {
            processingBitmap = false;
          });
      } catch {
        processingBitmap = false;
      }
    }, SAMPLE_INTERVAL_MS);

    flushId = setInterval(() => {
      void flushSignals();
    }, FLUSH_SIGNALS_MS);

    return () => {
      cancelled = true;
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
