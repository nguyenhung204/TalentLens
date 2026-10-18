import { startPcmCapture } from './pcm-capture';
import type { AudioUplinkFormat } from './uplink-format';

/** MediaRecorder timeslice for the legacy uplink. */
export const MEDIA_RECORDER_TIMESLICE_MS = 250;

/**
 * Legacy uplink container, in preference order. WebM/Opus is what the
 * server decodes incrementally; audio/mp4 only exists so Safari < 18.4 can
 * record at all (the server then auto-detects the container).
 */
const LEGACY_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
] as const;

export function pickLegacyMimeType(
  isTypeSupported: ((type: string) => boolean) | undefined = typeof MediaRecorder !==
    'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
    ? (type) => MediaRecorder.isTypeSupported(type)
    : undefined,
): string {
  if (!isTypeSupported) return LEGACY_MIME_CANDIDATES[0];
  return LEGACY_MIME_CANDIDATES.find((type) => isTypeSupported(type)) ?? LEGACY_MIME_CANDIDATES[0];
}

/** Join-payload format for a legacy MIME type (undefined → server auto-detects). */
export function uplinkFormatForMime(mimeType: string): AudioUplinkFormat | undefined {
  return mimeType.startsWith('audio/webm') ? 'webm_opus' : undefined;
}

/**
 * One running source of uplink chunks. Pausing = stop(); resuming = a new
 * producer, so a MediaRecorder always restarts with a fresh container header
 * and the PCM framer never carries a stale partial frame across a pause.
 */
export interface ChunkProducer {
  readonly format: AudioUplinkFormat | undefined;
  stop: () => void;
}

export function createMediaRecorderProducer(
  stream: MediaStream,
  mimeType: string,
  onData: (chunk: Blob) => void,
): ChunkProducer {
  const recorder = new MediaRecorder(stream, { mimeType });
  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data.size > 0) onData(event.data);
  };
  recorder.start(MEDIA_RECORDER_TIMESLICE_MS);
  return {
    format: uplinkFormatForMime(mimeType),
    stop: () => {
      // The tail of a stopped segment is never forwarded: a new segment (new
      // header) follows on resume/reconnect.
      recorder.ondataavailable = null;
      if (recorder.state === 'inactive') return;
      try {
        recorder.stop();
      } catch {
        // Already stopped by the browser (track ended).
      }
    },
  };
}

export function createPcmProducer(
  context: AudioContext,
  source: AudioNode,
  onData: (chunk: Blob) => void,
): ChunkProducer {
  const capture = startPcmCapture(context, source, (frame) => {
    onData(new Blob([frame], { type: 'application/octet-stream' }));
  });
  return {
    format: 'pcm_s16le_16k',
    stop: () => capture.stop(),
  };
}
