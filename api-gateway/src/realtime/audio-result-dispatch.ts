import { Logger } from '@nestjs/common';
import { FlowState } from './audio-flow-controller';
import type { AudioStreamCallbacks } from './audio-stream-manager';

/**
 * Route one StreamAudio response (transcription / flow control / assembly)
 * to the stream's callbacks. Staleness is checked by the caller.
 */
export function dispatchAudioResult(
  sessionId: string,
  result: any,
  callbacks: AudioStreamCallbacks,
  logger: Pick<Logger, 'debug' | 'warn'>,
): void {
  // @grpc/proto-loader returns oneof fields directly on the object
  // (not wrapped in result.$case like ts-proto)
  if (result.transcription) {
    const transcription = result.transcription;
    // Defensive: proto-loader camelCases is_final → isFinal, but tolerate
    // snake_case if a loader keepCase flip ever ships.
    const isFinal = Boolean(transcription.isFinal ?? transcription.is_final);
    if (isFinal) {
      logger.debug(
        `transcript:final session=${sessionId} len=${String(transcription.text ?? '').length}`,
      );
      callbacks.onTranscriptFinal(transcription.text);
    } else {
      callbacks.onTranscriptPartial(transcription.text);
    }
  } else if (result.flowControl) {
    const flowControl = result.flowControl;
    const signal =
      flowControl.signal === 'READY' || flowControl.signal === 1
        ? FlowState.READY
        : FlowState.WAIT;
    callbacks.onFlowControl(signal);
  } else if (result.assembly) {
    const assembly = result.assembly;
    callbacks.onAudioAssembled(
      assembly.sessionId,
      assembly.questionId,
      assembly.minioPath,
    );
  } else {
    logger.warn(
      `Unknown AudioResult type for session ${sessionId}: ${JSON.stringify(Object.keys(result))}`,
    );
  }
}
