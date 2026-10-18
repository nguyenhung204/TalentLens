import { Logger } from '@nestjs/common';

/** One audio frame waiting to be written to a gRPC stream. */
export interface PendingAudio {
  data: Buffer;
  isFinal: boolean;
}

/** Per-session reconnect backoff after a stream error. */
export interface StreamBackoff {
  failures: number;
  until: number;
  /** Frames received during the backoff window, replayed on reconnect. */
  pending: PendingAudio[];
  dropped: number;
}

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/** Max frames held per session while backing off or waiting for 'drain'. */
export const MAX_QUEUED_CHUNKS = envInt('AUDIO_STREAM_MAX_QUEUED_CHUNKS', 64);
const STREAM_BACKOFF_BASE_MS = 250;
const STREAM_BACKOFF_MAX_MS = 5_000;

/** Drop the oldest non-final frame (an isFinal marker must survive). */
export function dropOldest(queue: PendingAudio[]): void {
  const index = queue.findIndex((frame) => !frame.isFinal);
  queue.splice(index === -1 ? 0 : index, 1);
}

export function holdFrame(
  entry: StreamBackoff,
  frame: PendingAudio,
  sessionId: string,
  logger: Pick<Logger, 'warn'>,
): void {
  entry.pending.push(frame);
  if (entry.pending.length > MAX_QUEUED_CHUNKS) {
    dropOldest(entry.pending);
    entry.dropped += 1;
    if (entry.dropped % 50 === 1) {
      logger.warn(
        `Audio stream backoff for session ${sessionId}: dropped ${entry.dropped} oldest chunk(s)`,
      );
    }
  }
}

/** Register one more failure (exponential window) and hold `frames`. */
export function enterBackoff(
  backoffs: Map<string, StreamBackoff>,
  sessionId: string,
  frames: PendingAudio[],
  logger: Pick<Logger, 'warn'>,
): StreamBackoff {
  const entry = backoffs.get(sessionId) ?? {
    failures: 0,
    until: 0,
    pending: [],
    dropped: 0,
  };
  entry.failures += 1;
  entry.until =
    Date.now() +
    Math.min(
      STREAM_BACKOFF_MAX_MS,
      STREAM_BACKOFF_BASE_MS * 2 ** (entry.failures - 1),
    );
  for (const frame of frames) holdFrame(entry, frame, sessionId, logger);
  backoffs.set(sessionId, entry);
  return entry;
}
