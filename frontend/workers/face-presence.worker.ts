/// <reference lib="webworker" />
/**
 * Edge face-presence worker — MediaPipe Face Landmarker @ IMAGE mode.
 * Main thread sends ImageBitmap frames at 3–5 FPS; worker returns counts/gaze.
 */

import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';

type WorkerInMessage =
  | { type: 'INIT'; wasmBase?: string; modelPath?: string }
  | {
      type: 'DETECT';
      requestId: number;
      frame: ImageBitmap;
      timestamp?: number;
    };

type WorkerOutMessage =
  | { type: 'READY' }
  | { type: 'ERROR'; error: string; requestId?: number }
  | { type: 'DISABLED_AIR_GAPPED'; error: string }
  | {
      type: 'RESULT';
      payload: {
        requestId: number;
        numFaces: number;
        isGazeDeviated: boolean;
        timestamp: number;
      };
    };

let faceLandmarker: FaceLandmarker | null = null;
let isInitializing = false;

const DEFAULT_WASM = '/models/wasm';
const CDN_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const DEFAULT_MODEL = '/models/face_landmarker.task';

function yawPitchFromMatrix(
  data: Float32Array | number[],
): { yaw: number; pitch: number } {
  const m8 = Number(data[8] ?? 0);
  const m9 = Number(data[9] ?? 0);
  const m10 = Number(data[10] ?? 0);
  const yaw = Math.atan2(m8, m10) * (180 / Math.PI);
  const clamped = Math.max(-1, Math.min(1, -m9));
  const pitch = Math.asin(clamped) * (180 / Math.PI);
  return { yaw, pitch };
}

async function initLandmarker(wasmBase?: string, modelPath?: string) {
  if (faceLandmarker || isInitializing) return;
  isInitializing = true;
  const bases = [wasmBase || DEFAULT_WASM, CDN_WASM].filter(
    (v, i, arr) => Boolean(v) && arr.indexOf(v) === i,
  );
  let lastError: unknown = null;
  try {
    for (const base of bases) {
      try {
        const filesetResolver = await FilesetResolver.forVisionTasks(base);
        faceLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath: modelPath || DEFAULT_MODEL,
            delegate: 'GPU',
          },
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          runningMode: 'IMAGE',
          numFaces: 2,
        });
        const ready: WorkerOutMessage = { type: 'READY' };
        self.postMessage(ready);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    const errMsg =
      lastError instanceof Error ? lastError.message : String(lastError);
    const airGapped: WorkerOutMessage = {
      type: 'DISABLED_AIR_GAPPED',
      error: `Local WASM and CDN both failed: ${errMsg}`,
    };
    self.postMessage(airGapped);
    const err: WorkerOutMessage = {
      type: 'ERROR',
      error: errMsg,
    };
    self.postMessage(err);
  } finally {
    isInitializing = false;
  }
}

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'INIT') {
    await initLandmarker(data.wasmBase, data.modelPath);
    return;
  }

  if (data.type === 'DETECT' && faceLandmarker) {
    const bitmap = data.frame;
    try {
      const result = faceLandmarker.detect(bitmap);
      const numFaces = result.faceLandmarks?.length ?? 0;
      let isGazeDeviated = false;

      if (numFaces === 1 && result.facialTransformationMatrixes?.length) {
        const matrix = result.facialTransformationMatrixes[0];
        const raw = (matrix as { data?: Float32Array | number[] }).data ?? matrix;
        if (raw && (raw as ArrayLike<number>).length >= 11) {
          const { yaw, pitch } = yawPitchFromMatrix(
            raw as Float32Array | number[],
          );
          if (Math.abs(yaw) > 45 || Math.abs(pitch) > 45) {
            isGazeDeviated = true;
          }
        }
      }

      const out: WorkerOutMessage = {
        type: 'RESULT',
        payload: {
          requestId: data.requestId,
          numFaces,
          isGazeDeviated,
          timestamp: data.timestamp ?? Date.now(),
        },
      };
      self.postMessage(out);
    } catch (error) {
      const err: WorkerOutMessage = {
        type: 'ERROR',
        error: error instanceof Error ? error.message : String(error),
        requestId: data.requestId,
      };
      self.postMessage(err);
    } finally {
      bitmap.close();
    }
  }
};

export {};
