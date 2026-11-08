/// <reference lib="webworker" />
/**
 * Edge face-presence worker — MediaPipe Face Landmarker @ IMAGE mode.
 * Main thread sends ImageBitmap frames at 3–5 FPS; worker returns counts/gaze.
 */

import { FilesetResolver, FaceLandmarker, ObjectDetector } from '@mediapipe/tasks-vision';
import {
  LOOKING_AWAY_MAX_PITCH_DEG,
  LOOKING_AWAY_MAX_YAW_DEG,
} from '../lib/proctoring/types';

type WorkerInMessage =
  | { type: 'INIT'; wasmBase?: string; modelPath?: string }
  | {
      type: 'DETECT';
      requestId: number;
      /** ImageData when the browser has no createImageBitmap. */
      frame: ImageBitmap | ImageData;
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
        /**
         * Only checked when no face was found: is a person still in frame
         * (face covered, turned away, backlit)? null = person detector unavailable.
         */
        personPresent: boolean | null;
        isGazeDeviated: boolean;
        yaw?: number;
        pitch?: number;
        timestamp: number;
      };
    };

let faceLandmarker: FaceLandmarker | null = null;
let personDetector: ObjectDetector | null = null;
let isInitializing = false;

const DEFAULT_WASM = '/models/wasm';
const CDN_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const DEFAULT_MODEL = '/models/face_landmarker.task';
const PERSON_MODELS = [
  '/models/efficientdet_lite0.tflite',
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite',
];
/** COCO "person" scores of a seated candidate with a hidden face sit well above this. */
const PERSON_MIN_SCORE = 0.4;
/** GPU first; WebGL can be missing or blocked (Safari workers, old GPUs), so retry on CPU. */
const DELEGATES = ['GPU', 'CPU'] as const;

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

/**
 * Optional second model: tells "nobody in front of the camera" apart from
 * "someone there whose face the landmarker cannot read". Failure is not fatal;
 * results then carry personPresent = null and absence is reported as before.
 */
async function initPersonDetector(
  filesetResolver: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
  delegate: (typeof DELEGATES)[number],
): Promise<ObjectDetector | null> {
  for (const modelAssetPath of PERSON_MODELS) {
    // Same delegate as the landmarker first; it is known to work here.
    for (const d of delegate === 'GPU' ? DELEGATES : (['CPU'] as const)) {
      try {
        return await ObjectDetector.createFromOptions(filesetResolver, {
          baseOptions: { modelAssetPath, delegate: d },
          runningMode: 'IMAGE',
          categoryAllowlist: ['person'],
          scoreThreshold: PERSON_MIN_SCORE,
          maxResults: 1,
        });
      } catch {
        // next delegate / model source
      }
    }
  }
  return null;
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
      let filesetResolver: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
      try {
        filesetResolver = await FilesetResolver.forVisionTasks(base);
      } catch (error) {
        lastError = error;
        continue;
      }
      for (const delegate of DELEGATES) {
        try {
          faceLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
              modelAssetPath: modelPath || DEFAULT_MODEL,
              delegate,
            },
            outputFaceBlendshapes: false,
            outputFacialTransformationMatrixes: true,
            runningMode: 'IMAGE',
            // A second person who is half out of frame or turned sideways scores
            // well below the 0.5 defaults; a false positive only costs the
            // reviewer a look, a miss hides a second person for minutes.
            minFaceDetectionConfidence: 0.3,
            minFacePresenceConfidence: 0.3,
            minTrackingConfidence: 0.3,
            numFaces: 4,
          });
          personDetector = await initPersonDetector(filesetResolver, delegate);
          const ready: WorkerOutMessage = { type: 'READY' };
          self.postMessage(ready);
          return;
        } catch (error) {
          lastError = error;
        }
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
    const frame = data.frame;
    try {
      const result = faceLandmarker.detect(frame);
      const numFaces = result.faceLandmarks?.length ?? 0;
      let personPresent: boolean | null = null;
      if (numFaces === 0 && personDetector) {
        try {
          personPresent = (personDetector.detect(frame).detections?.length ?? 0) > 0;
        } catch {
          personPresent = null;
        }
      }
      let isGazeDeviated = false;
      let pose: { yaw: number; pitch: number } | null = null;

      if (numFaces === 1 && result.facialTransformationMatrixes?.length) {
        const matrix = result.facialTransformationMatrixes[0];
        const raw = (matrix as { data?: Float32Array | number[] }).data ?? matrix;
        if (raw && (raw as ArrayLike<number>).length >= 11) {
          pose = yawPitchFromMatrix(raw as Float32Array | number[]);
          isGazeDeviated =
            Math.abs(pose.yaw) > LOOKING_AWAY_MAX_YAW_DEG ||
            Math.abs(pose.pitch) > LOOKING_AWAY_MAX_PITCH_DEG;
        }
      }

      const out: WorkerOutMessage = {
        type: 'RESULT',
        payload: {
          requestId: data.requestId,
          numFaces,
          personPresent,
          isGazeDeviated,
          ...(pose ? { yaw: Math.round(pose.yaw), pitch: Math.round(pose.pitch) } : {}),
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
      if ('close' in frame && typeof frame.close === 'function') frame.close();
    }
  }
};

export {};
