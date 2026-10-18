import { Logger } from '@nestjs/common';
import { ClientReadableStream } from '@grpc/grpc-js';
import { AudioChunk, TTSRequest } from '../../../generated/ts/ai_service';

export type TtsStreamMap = Map<string, ClientReadableStream<AudioChunk>>;

export interface TtsStreamCallbacks {
  onTTSAudio: (audioData: Buffer) => void;
  onError: (error: Error) => void;
  onEnd: () => void;
}

type TtsLogger = Pick<Logger, 'log' | 'debug' | 'error' | 'warn'>;

/**
 * Cancel the in-flight TTS stream for a session (barge-in / interrupt).
 * No-op if there is no active TTS stream. Returns true if one was cancelled.
 */
export function cancelTtsStream(
  streams: TtsStreamMap,
  sessionId: string,
  logger: TtsLogger,
): boolean {
  const ttsStream = streams.get(sessionId);
  if (!ttsStream) return false;
  logger.log(`Cancelling in-flight TTS stream for session ${sessionId}`);
  streams.delete(sessionId);
  try {
    ttsStream.cancel();
  } catch (error) {
    logger.warn(
      `Failed to cancel TTS stream for session ${sessionId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return true;
}

/** Start GenerateTTS and stream audio chunks back via callbacks. */
export function startTtsStream(
  createStream: (request: TTSRequest) => ClientReadableStream<AudioChunk>,
  streams: TtsStreamMap,
  request: TTSRequest,
  callbacks: TtsStreamCallbacks,
  logger: TtsLogger,
): void {
  logger.log(
    `Starting TTS stream for session ${request.sessionId}: "${request.text.substring(0, 50)}..."`,
  );
  // Barge-in safety: never let two TTS streams for the same session talk over
  // each other. Cancel any previous one before starting a new turn.
  cancelTtsStream(streams, request.sessionId, logger);

  const ttsStream = createStream(request);
  streams.set(request.sessionId, ttsStream);
  const release = () => {
    if (streams.get(request.sessionId) === ttsStream) {
      streams.delete(request.sessionId);
    }
  };

  ttsStream.on('data', (chunk: AudioChunk) => {
    callbacks.onTTSAudio(Buffer.from(chunk.data));
  });
  ttsStream.on('error', (error: Error) => {
    const msg = error.message || '';
    // Client cancel on barge-in / next-turn supersede is expected — not a fault.
    if (/CANCELLED/i.test(msg)) {
      logger.debug(`TTS stream cancelled for session ${request.sessionId}`);
    } else {
      logger.error(`TTS stream error for session ${request.sessionId}: ${msg}`);
    }
    release();
    callbacks.onError(error);
  });
  ttsStream.on('end', () => {
    logger.debug(`TTS stream completed for session ${request.sessionId}`);
    release();
    callbacks.onEnd();
  });
}
