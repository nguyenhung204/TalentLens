import { Injectable, Logger } from '@nestjs/common';
import {
  ClientDuplexStream,
  ClientReadableStream,
  Metadata,
} from '@grpc/grpc-js';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import {
  AudioChunk,
  AudioResult,
  FlowSignalType,
  TTSRequest,
} from '../../../generated/ts/ai_service';
import { FlowState } from './audio-flow-controller';

/**
 * Callbacks for handling responses from the AI Service gRPC audio stream.
 */
export interface AudioStreamCallbacks {
  /** Called when a partial transcription result is received. */
  onTranscriptPartial: (text: string) => void;
  /** Called when a final transcription result is received. */
  onTranscriptFinal: (text: string) => void;
  /** Called when a flow control signal (READY/WAIT) is received. */
  onFlowControl: (signal: FlowState) => void;
  /** Called when audio assembly completes with the MinIO path. */
  onAudioAssembled: (
    sessionId: string,
    questionId: string,
    minioPath: string,
  ) => void;
  /** Called when a TTS audio chunk is received. */
  onTTSAudio: (audioData: Buffer) => void;
  /** Called when the gRPC stream encounters an error. */
  onError: (error: Error) => void;
  /** Called when the gRPC stream ends. */
  onEnd: () => void;
}

/**
 * Tracks per-session gRPC stream state.
 */
interface SessionStream {
  stream: ClientDuplexStream<AudioChunk, AudioResult>;
  sequenceNumber: number;
  sessionId: string;
  /** Workflow question id used for MinIO assembly labeling (x-question-id). */
  questionId?: string;
  /** Conversational identity for callback ownership; never inferred from questionId. */
  turnId?: string;
}

/**
 * AudioStreamManager manages bidirectional gRPC audio streams per session.
 *
 * It creates and reuses gRPC StreamAudio streams for each interview session,
 * forwards audio chunks from WebSocket clients to the AI Service,
 * and dispatches responses (transcription, flow control, assembly results)
 * back to the gateway for WebSocket emission.
 */
@Injectable()
export class AudioStreamManager {
  private readonly logger = new Logger(AudioStreamManager.name);
  private readonly activeStreams = new Map<string, SessionStream>();
  /** In-flight TTS streams per session, so they can be cancelled on barge-in. */
  private readonly activeTtsStreams = new Map<
    string,
    ClientReadableStream<AudioChunk>
  >();

  constructor(private readonly grpcClient: GrpcClientService) {}

  /**
   * Get or create a gRPC bidirectional audio stream for a session.
   * Attaches response listeners that invoke the provided callbacks.
   */
  getOrCreateStream(
    sessionId: string,
    callbacks: AudioStreamCallbacks,
    languagePreference?: string,
    sttHotwords?: string[],
    questionId?: string,
    turnId?: string,
  ): SessionStream {
    const existing = this.activeStreams.get(sessionId);
    if (existing) {
      // Recreate when the listening question id changed so assembly maps
      // to the correct interview_qa row (avoid stale x-question-id).
      if ((questionId && existing.questionId !== questionId) || (turnId && existing.turnId !== turnId)) {
        this.logger.log(
          `Recreating audio stream for session ${sessionId}: ` +
            `${existing.questionId ?? '(none)'} → ${questionId}`,
        );
        this.endStream(sessionId);
      } else {
        return existing;
      }
    }

    this.logger.log(
      `Creating gRPC audio stream for session ${sessionId}` +
        (languagePreference ? ` (language: ${languagePreference})` : '') +
        (sttHotwords?.length ? ` (hotwords: ${sttHotwords.join(',')})` : '') +
        (questionId ? ` (question: ${questionId})` : ''),
    );

    // Forward the session language so the STT engine can force the
    // transcription language instead of auto-detecting per partial.
    // Hotwords are set once at stream open (stable Whisper initial_prompt).
    // questionId labels answer-audio assembly for the listening window.
    let metadata: Metadata | undefined;
    if (
      languagePreference ||
      (sttHotwords && sttHotwords.length > 0) ||
      questionId
    ) {
      metadata = new Metadata();
      if (languagePreference) {
        metadata.set('x-language-preference', languagePreference);
      }
      if (sttHotwords && sttHotwords.length > 0) {
        metadata.set('x-stt-hotwords', sttHotwords.slice(0, 12).join(','));
      }
      if (questionId) {
        metadata.set('x-question-id', questionId);
      }
      if (turnId) {
        metadata.set('x-turn-id', turnId);
      }
    }

    const stream = this.grpcClient.createAudioStream({ metadata });
    const sessionStream: SessionStream = {
      stream,
      sequenceNumber: 0,
      sessionId,
      questionId,
      turnId,
    };

    // Listen for responses from the AI Service
    stream.on('data', (result: AudioResult) => {
      this.handleAudioResult(sessionId, result, callbacks);
    });

    stream.on('error', (error: Error) => {
      this.logger.error(
        `gRPC audio stream error for session ${sessionId}: ${error.message}`,
      );
      this.activeStreams.delete(sessionId);
      callbacks.onError(error);
    });

    stream.on('end', () => {
      this.logger.log(`gRPC audio stream ended for session ${sessionId}`);
      this.activeStreams.delete(sessionId);
      callbacks.onEnd();
    });

    this.activeStreams.set(sessionId, sessionStream);
    return sessionStream;
  }

  /**
   * Send an audio chunk through the gRPC stream for a session.
   * Creates the stream if it doesn't exist yet.
   */
  sendAudioChunk(
    sessionId: string,
    audioData: Buffer,
    callbacks: AudioStreamCallbacks,
    isFinal = false,
    languagePreference?: string,
    sttHotwords?: string[],
    questionId?: string,
    turnId?: string,
  ): void {
    const sessionStream = this.getOrCreateStream(
      sessionId,
      callbacks,
      languagePreference,
      sttHotwords,
      questionId,
      turnId,
    );
    sessionStream.sequenceNumber += 1;

    const chunk: AudioChunk = {
      data: audioData,
      sessionId,
      sequenceNumber: sessionStream.sequenceNumber,
      isFinal,
    };

    sessionStream.stream.write(chunk);
  }

  /**
   * End the current listening stream (finalizes assembly) and reopen with a
   * new x-question-id so answer audio segments per interview turn.
   */
  rotateListeningStream(
    sessionId: string,
    questionId: string,
    callbacks: AudioStreamCallbacks,
    languagePreference?: string,
    sttHotwords?: string[],
    turnId?: string,
  ): SessionStream {
    const existing = this.activeStreams.get(sessionId);
    if (existing?.questionId === questionId && existing.turnId === turnId) {
      return existing;
    }
    if (existing) {
      this.logger.log(
        `Rotating audio stream for session ${sessionId}: ` +
          `${existing.questionId ?? '(none)'} → ${questionId}`,
      );
      this.endStream(sessionId);
    }
    return this.getOrCreateStream(
      sessionId,
      callbacks,
      languagePreference,
      sttHotwords,
      questionId,
      turnId,
    );
  }

  /**
   * End the gRPC audio stream for a session (signals no more data).
   */
  endStream(sessionId: string): void {
    const sessionStream = this.activeStreams.get(sessionId);
    if (sessionStream) {
      this.logger.log(`Ending gRPC audio stream for session ${sessionId}`);
      sessionStream.stream.end();
      this.activeStreams.delete(sessionId);
    }
  }

  /**
   * Call GenerateTTS on the AI Service and stream audio chunks back via callback.
   */
  generateTTS(
    request: TTSRequest,
    callbacks: Pick<AudioStreamCallbacks, 'onTTSAudio' | 'onError' | 'onEnd'>,
  ): void {
    this.logger.log(
      `Starting TTS stream for session ${request.sessionId}: "${request.text.substring(0, 50)}..."`,
    );

    // Barge-in safety: never let two TTS streams for the same session talk over
    // each other. Cancel any previous one before starting a new turn.
    this.cancelTTS(request.sessionId);

    const ttsStream = this.grpcClient.createTTSStream(request);
    this.activeTtsStreams.set(request.sessionId, ttsStream);

    ttsStream.on('data', (chunk: AudioChunk) => {
      callbacks.onTTSAudio(Buffer.from(chunk.data));
    });

    ttsStream.on('error', (error: Error) => {
      const msg = error.message || '';
      // Client cancel on barge-in / next-turn supersede is expected — not a fault.
      if (/CANCELLED/i.test(msg)) {
        this.logger.debug(
          `TTS stream cancelled for session ${request.sessionId}`,
        );
      } else {
        this.logger.error(
          `TTS stream error for session ${request.sessionId}: ${msg}`,
        );
      }
      if (this.activeTtsStreams.get(request.sessionId) === ttsStream) {
        this.activeTtsStreams.delete(request.sessionId);
      }
      callbacks.onError(error);
    });

    ttsStream.on('end', () => {
      this.logger.debug(
        `TTS stream completed for session ${request.sessionId}`,
      );
      if (this.activeTtsStreams.get(request.sessionId) === ttsStream) {
        this.activeTtsStreams.delete(request.sessionId);
      }
      callbacks.onEnd();
    });
  }

  /**
   * Cancel the in-flight TTS stream for a session (barge-in / interrupt).
   * No-op if there is no active TTS stream. Returns true if one was cancelled.
   */
  cancelTTS(sessionId: string): boolean {
    const ttsStream = this.activeTtsStreams.get(sessionId);
    if (!ttsStream) return false;
    this.logger.log(`Cancelling in-flight TTS stream for session ${sessionId}`);
    this.activeTtsStreams.delete(sessionId);
    try {
      ttsStream.cancel();
    } catch (error) {
      this.logger.warn(
        `Failed to cancel TTS stream for session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return true;
  }

  /**
   * Check if a session has an active gRPC audio stream.
   */
  hasActiveStream(sessionId: string): boolean {
    return this.activeStreams.has(sessionId);
  }

  /**
   * Destroy all active streams (used on shutdown).
   */
  destroyAll(): void {
    for (const [sessionId, sessionStream] of this.activeStreams) {
      this.logger.log(`Destroying stream for session ${sessionId}`);
      sessionStream.stream.end();
    }
    this.activeStreams.clear();
  }

  /**
   * Handle an AudioResult message from the gRPC response stream.
   * Dispatches to the appropriate callback based on the result type.
   */
  private handleAudioResult(
    sessionId: string,
    result: any,
    callbacks: AudioStreamCallbacks,
  ): void {
    // @grpc/proto-loader returns oneof fields directly on the object
    // (not wrapped in result.$case like ts-proto)
    if (result.transcription) {
      const transcription = result.transcription;
      // Defensive: proto-loader camelCases is_final → isFinal, but tolerate
      // snake_case if a loader keepCase flip ever ships.
      const isFinal = Boolean(transcription.isFinal ?? transcription.is_final);
      if (isFinal) {
        this.logger.debug(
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
      this.logger.warn(
        `Unknown AudioResult type for session ${sessionId}: ${JSON.stringify(Object.keys(result))}`,
      );
    }
  }
}
