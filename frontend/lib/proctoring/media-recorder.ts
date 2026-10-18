/**
 * Camera/screen MediaRecorder setup. WebM first (Chrome, Firefox, Safari
 * 18.4+), then MP4/H.264 for Safari before 18.4, which records MP4 only.
 * The server stores whatever container the recorder really produced
 * (P2), so callers must upload `recorder.mimeType`, never a hard-coded type.
 */

export const PLAIN_WEBM = 'video/webm';
export const PLAIN_MP4 = 'video/mp4';

/** Prefer VP9 (cleaner timeslice boundaries) → VP8 → plain webm → mp4. */
const VIDEO_ONLY_MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  PLAIN_WEBM,
  'video/mp4;codecs=avc1',
  PLAIN_MP4,
];

/**
 * A stream with an audio track needs a mime that names an audio codec too:
 * Firefox rejects `video/webm;codecs=vp8` for a stream carrying audio
 * ("An audio track cannot be recorded").
 */
const AUDIO_VIDEO_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  PLAIN_WEBM,
  'video/mp4;codecs=avc1,mp4a',
  PLAIN_MP4,
];

function isSupported(mime: string): boolean {
  try {
    return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime);
  } catch {
    return false;
  }
}

/** First supported candidate, or '' to let the browser pick its default container. */
export function pickRecorderMimeType(hasAudio: boolean): string {
  const candidates = hasAudio ? AUDIO_VIDEO_MIME_CANDIDATES : VIDEO_ONLY_MIME_CANDIDATES;
  return candidates.find(isSupported) ?? '';
}

/** Codec-less type of the same container: `video/mp4;codecs=…` → `video/mp4`. */
export function plainContainerOf(mime: string): string {
  const base = mime.split(';')[0].trim().toLowerCase();
  return base === PLAIN_MP4 ? PLAIN_MP4 : base === PLAIN_WEBM ? PLAIN_WEBM : '';
}

/**
 * Content type to declare for an uploaded chunk: what the recorder reports,
 * else the blob's own type, else the requested mime. WebM is only the last
 * resort for old browsers that leave every field empty.
 */
export function resolveChunkContentType(
  recorderMime: string | undefined,
  blobType: string | undefined,
  requestedMime?: string,
): string {
  return recorderMime || blobType || requestedMime || PLAIN_WEBM;
}

function isNotSupportedError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'NotSupportedError'
  );
}

export interface RecorderBitrates {
  videoBitsPerSecond: number;
  audioBitsPerSecond?: number;
}

/**
 * Creates and starts a recorder for `stream`. `isTypeSupported` can claim a
 * codec the encoder then refuses at construction/start time, so a
 * NotSupportedError falls back to the codec-less container of the same
 * family (Safari 18.4 betas broke specific MP4 profiles).
 */
export function startStreamRecorder(
  stream: MediaStream,
  bitrates: RecorderBitrates,
  onData: (event: BlobEvent) => void,
  timesliceMs: number,
): MediaRecorder {
  const hasAudio = (stream.getAudioTracks?.() ?? []).length > 0;
  const preferred = pickRecorderMimeType(hasAudio);
  // '' (browser default) only when no candidate is supported at all.
  const attempts = preferred
    ? [preferred, plainContainerOf(preferred)].filter((mime, i, all) => mime && all.indexOf(mime) === i)
    : [''];
  const create = (mimeType: string): MediaRecorder => {
    const options: MediaRecorderOptions = mimeType ? { mimeType, ...bitrates } : { ...bitrates };
    const recorder = new MediaRecorder(stream, options);
    recorder.ondataavailable = onData;
    recorder.start(timesliceMs);
    return recorder;
  };
  let lastError: unknown;
  for (const mime of attempts) {
    try {
      return create(mime);
    } catch (error) {
      if (!isNotSupportedError(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}
