import { Injectable, Logger } from '@nestjs/common';
import { ClientDuplexStream } from '@grpc/grpc-js';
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
  onAudioAssembled: (sessionId: string, questionId: string, minioPath: string) => void;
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

  constructor(private readonly grpcClient: GrpcClientService) {}

  /**
   * Get or create a gRPC bidirectional audio stream for a session.
   * Attaches response listeners that invoke the provided callbacks.
   */
  getOrCreateStream(
    sessionId: string,
    callbacks: AudioStreamCallbacks,
  ): SessionStream {
    const existing = this.activeStreams.get(sessionId);
    if (existing) {
      return existing;
    }

    this.logger.log(`Creating gRPC audio stream for session ${sessionId}`);

    const stream = this.grpcClient.createAudioStream();
    const sessionStream: SessionStream = {
      stream,
      sequenceNumber: 0,
      sessionId,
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
  ): void {
    const sessionStream = this.getOrCreateStream(sessionId, callbacks);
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

    const ttsStream = this.grpcClient.createTTSStream(request);

    ttsStream.on('data', (chunk: AudioChunk) => {
      callbacks.onTTSAudio(Buffer.from(chunk.data));
    });

    ttsStream.on('error', (error: Error) => {
      this.logger.error(
        `TTS stream error for session ${request.sessionId}: ${error.message}`,
      );
      callbacks.onError(error);
    });

    ttsStream.on('end', () => {
      this.logger.debug(`TTS stream completed for session ${request.sessionId}`);
      callbacks.onEnd();
    });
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
      if (transcription.isFinal) {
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
