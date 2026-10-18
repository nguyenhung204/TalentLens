/**
 * Camera frame helpers for the face-presence loop: brightness (low-light
 * suppression), detection frames with a fallback for browsers whose
 * createImageBitmap ignores/rejects resize options, and evidence snapshots.
 */

/** Mean luma (0–255) below which face detection is not trusted. */
export const LOW_LIGHT_LUMA = 40;
export const SNAPSHOT_MAX_WIDTH = 320;
export const SNAPSHOT_MAX_BYTES = 200 * 1024;
export const MAX_SNAPSHOTS_PER_SESSION = 20;
const SNAPSHOT_QUALITIES = [0.8, 0.65, 0.5, 0.35];
const BRIGHTNESS_W = 32;
const BRIGHTNESS_H = 24;

/** Rec.601 luma averaged over RGBA pixels. */
export function meanLuma(rgba: ArrayLike<number>): number {
  const pixels = Math.floor(rgba.length / 4);
  if (pixels === 0) return 0;
  let sum = 0;
  for (let i = 0; i < pixels * 4; i += 4) {
    sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  }
  return sum / pixels;
}

export function isTooDark(luma: number | null): boolean {
  return luma !== null && luma < LOW_LIGHT_LUMA;
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** Mean luma of the current frame on a tiny canvas; null when it cannot be read. */
export function measureBrightness(
  video: HTMLVideoElement,
  cache: { canvas?: HTMLCanvasElement },
): number | null {
  try {
    cache.canvas ??= makeCanvas(BRIGHTNESS_W, BRIGHTNESS_H);
    const ctx = cache.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, BRIGHTNESS_W, BRIGHTNESS_H);
    return meanLuma(ctx.getImageData(0, 0, BRIGHTNESS_W, BRIGHTNESS_H).data);
  } catch {
    return null;
  }
}

export interface FrameGrabState {
  /** Set once createImageBitmap rejected resize options: use the canvas path from then on. */
  resizeUnsupported?: boolean;
  canvas?: HTMLCanvasElement;
}

/**
 * A downscaled frame for the worker. Prefers createImageBitmap with resize
 * options; falls back to drawing on a canvas, then to raw ImageData when
 * createImageBitmap does not exist at all.
 */
export async function grabDetectionFrame(
  video: HTMLVideoElement,
  width: number,
  height: number,
  state: FrameGrabState,
): Promise<ImageBitmap | ImageData> {
  const hasBitmap = typeof createImageBitmap === 'function';
  if (hasBitmap && !state.resizeUnsupported) {
    try {
      return await createImageBitmap(video, {
        resizeWidth: width,
        resizeHeight: height,
        resizeQuality: 'low',
      });
    } catch {
      state.resizeUnsupported = true;
    }
  }
  if (!state.canvas || state.canvas.width !== width || state.canvas.height !== height) {
    state.canvas = makeCanvas(width, height);
  }
  const ctx = state.canvas.getContext('2d', { willReadFrequently: !hasBitmap });
  if (!ctx) throw new Error('canvas 2d unavailable');
  ctx.drawImage(video, 0, 0, width, height);
  if (hasBitmap) return createImageBitmap(state.canvas);
  return ctx.getImageData(0, 0, width, height);
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    } catch {
      resolve(null);
    }
  });
}

/** JPEG evidence frame, 320 px wide, re-encoded at lower quality until ≤ 200 KB. */
export async function captureSnapshotJpeg(video: HTMLVideoElement): Promise<Blob | null> {
  const sw = video.videoWidth;
  const sh = video.videoHeight;
  if (sw <= 0 || sh <= 0) return null;
  const scale = Math.min(1, SNAPSHOT_MAX_WIDTH / sw);
  const canvas = makeCanvas(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of SNAPSHOT_QUALITIES) {
    const blob = await canvasToBlob(canvas, quality);
    if (blob && blob.size <= SNAPSHOT_MAX_BYTES) return blob;
  }
  return null;
}
