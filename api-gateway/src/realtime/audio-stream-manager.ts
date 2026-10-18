import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ClientDuplexStream, ClientReadableStream } from '@grpc/grpc-js';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import {
  AudioChunk,
  AudioResult,
  FlowSignalType,
  TTSRequest,
} from '../../../generated/ts/ai_service';
import { FlowState } from './audio-flow-controller';
import {
  dropOldest,
  enterBackoff,
  holdFrame,
  MAX_QUEUED_CHUNKS,
  PendingAudio,
  StreamBackoff,
} from './audio-stream-backoff';
import {
  AudioUplinkFormat,
  buildAudioStreamMetadata,
} from './audio-stream-metadata';
import { cancelTtsStream, startTtsStream } from './tts-stream';
import { dispatchAudioResult } from './audio-result-dispatch';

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

const GRPC_STATUS_CANCELLED = 1;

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
  /** Stream generation ID for identifying stale streams. */
  streamGeneration?: number;
  /** True after write() returned false, until the stream emits 'drain'. */
  waitingForDrain?: boolean;
  /** Frames held while waiting for 'drain' (bounded, drop-oldest). */
  queue?: PendingAudio[];
  droppedWhileDraining?: number;
  /** Whether the AI Service has answered on this stream yet. */
  receivedData?: boolean;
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
export class AudioStreamManager implements OnModuleDestroy {
  private readonly logger = new Logger(AudioStreamManager.name);
  private readonly activeStreams = new Map<string, SessionStream>();
  /** In-flight TTS streams per session, so they can be cancelled on barge-in. */
  private readonly activeTtsStreams = new Map<
    string,
    ClientReadableStream<AudioChunk>
  >();

  constructor(private readonly grpcClient: GrpcClientService) {}

  /** Per-stream callbacks to handle stale stream events correctly. */
  private readonly streamCallbacks = new Map<string, AudioStreamCallbacks>();
  /**
   * Monotonic stream generation counter, shared by all sessions. Being global
   * (instead of a per-session Map that was never pruned) it cannot leak, and
   * a recreated stream can never reuse the generation of a stale stream whose
   * late 'error'/'end' events are still in flight.
   */
  private generationSeq = 0;
  /** Reconnect backoff per session after a stream error. */
  private readonly backoffs = new Map<string, StreamBackoff>();
  /** Uplink container declared on session:join (sent as x-audio-format). */
  private readonly audioFormats = new Map<string, AudioUplinkFormat>();

  /** Remember the session's declared mic container for future streams. */
  setSessionAudioFormat(
    sessionId: string,
    format: AudioUplinkFormat | undefined,
  ): void {
    if (format) this.audioFormats.set(sessionId, format);
    else this.audioFormats.delete(sessionId);
  }

  getSessionAudioFormat(sessionId: string): AudioUplinkFormat | undefined {
    return this.audioFormats.get(sessionId);
  }

  onModuleDestroy(): void {
    this.destroyAll();
  }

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
      if (
        (questionId && existing.questionId !== questionId) ||
        (turnId && existing.turnId !== turnId)
      ) {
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

    // Language forces the STT language; hotwords are set once at stream open
    // (stable Whisper prompt); questionId/turnId label answer assembly; the
    // declared uplink format means the AI Service never sniffs containers.
    const metadata = buildAudioStreamMetadata({
      languagePreference,
      sttHotwords,
      questionId,
      turnId,
      audioFormat: this.audioFormats.get(sessionId),
    });

    const stream = this.grpcClient.createAudioStream({ metadata });

    this.generationSeq += 1;
    const streamGeneration = this.generationSeq;

    const sessionStream: SessionStream = {
      stream,
      sequenceNumber: 0,
      sessionId,
      questionId,
      turnId,
      streamGeneration,
      waitingForDrain: false,
      queue: [],
      droppedWhileDraining: 0,
      receivedData: false,
    };

    // Store callbacks per stream generation to ensure stale stream events don't
    // trigger callbacks for new streams
    const callbacksKey = `${sessionId}:${streamGeneration}`;
    this.streamCallbacks.set(callbacksKey, callbacks);

    // Listen for responses from the AI Service
    stream.on('data', (result: AudioResult) => {
      if (
        !sessionStream.receivedData &&
        this.activeStreams.get(sessionId) === sessionStream
      ) {
        // The AI Service is answering again: close the circuit and forget
        // this session's reconnect backoff.
        sessionStream.receivedData = true;
        this.grpcClient.recordSuccess('ai');
        this.backoffs.delete(sessionId);
      }
      this.handleAudioResult(sessionId, streamGeneration, result, callbacks);
    });

    stream.on('drain', () => {
      if (this.activeStreams.get(sessionId) !== sessionStream) return;
      sessionStream.waitingForDrain = false;
      const queued = sessionStream.queue ?? [];
      while (queued.length > 0 && !sessionStream.waitingForDrain) {
        this.writeChunk(sessionStream, queued.shift()!);
      }
    });

    stream.on('error', (error: Error) => {
      // Guard against stale stream events after generation replacement
      const activeStream = this.activeStreams.get(sessionId);
      if (!activeStream || activeStream.streamGeneration !== streamGeneration) {
        this.logger.debug(
          `Ignoring error from stale stream for session ${sessionId} (generation ${streamGeneration} != active ${activeStream?.streamGeneration})`,
        );
        return;
      }
      this.logger.error(
        `gRPC audio stream error for session ${sessionId}: ${error.message}`,
      );
      this.activeStreams.delete(sessionId);
      this.streamCallbacks.delete(callbacksKey);
      if ((error as { code?: number }).code !== GRPC_STATUS_CANCELLED) {
        this.grpcClient.recordFailure('ai');
        // Frames that never left the drain queue are replayed after backoff.
        enterBackoff(
          this.backoffs,
          sessionId,
          sessionStream.queue ?? [],
          this.logger,
        );
      }
      callbacks.onError(error);
    });

    stream.on('end', () => {
      // Guard against stale stream events after generation replacement
      const activeStream = this.activeStreams.get(sessionId);
      if (!activeStream || activeStream.streamGeneration !== streamGeneration) {
        this.logger.debug(
          `Ignoring end from stale stream for session ${sessionId} (generation ${streamGeneration} != active ${activeStream?.streamGeneration})`,
        );
        return;
      }
      this.logger.log(`gRPC audio stream ended for session ${sessionId}`);
      this.activeStreams.delete(sessionId);
      this.streamCallbacks.delete(callbacksKey);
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
    const frame: PendingAudio = { data: audioData, isFinal };
    const backoff = this.backoffs.get(sessionId);
    if (
      backoff &&
      !this.activeStreams.has(sessionId) &&
      Date.now() < backoff.until
    ) {
      // Do not hammer a failing AI Service with a new stream per chunk; hold
      // a bounded amount of audio and replay it once the window passes.
      holdFrame(backoff, frame, sessionId, this.logger);
      return;
    }

    let sessionStream: SessionStream;
    try {
      sessionStream = this.getOrCreateStream(
        sessionId,
        callbacks,
        languagePreference,
        sttHotwords,
        questionId,
        turnId,
      );
    } catch (error) {
      // Typically GrpcCircuitOpenError: buffer and back off instead of
      // throwing out of the socket handler on every chunk.
      const firstFailure = !backoff;
      const entry = enterBackoff(
        this.backoffs,
        sessionId,
        [frame],
        this.logger,
      );
      if (firstFailure) {
        this.logger.warn(
          `Cannot open audio stream for session ${sessionId} (backoff ${entry.until - Date.now()}ms): ${error instanceof Error ? error.message : String(error)}`,
        );
        callbacks.onError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
      return;
    }

    const held = this.backoffs.get(sessionId)?.pending;
    if (held?.length) {
      for (const pending of held.splice(0)) {
        this.writeChunk(sessionStream, pending);
      }
    }
    this.writeChunk(sessionStream, frame);
  }

  /**
   * Write respecting gRPC backpressure: once write() returns false, frames are
   * queued (bounded, drop-oldest) until the stream emits 'drain'.
   */
  private writeChunk(sessionStream: SessionStream, frame: PendingAudio): void {
    if (sessionStream.waitingForDrain) {
      const queue = (sessionStream.queue ??= []);
      queue.push(frame);
      if (queue.length > MAX_QUEUED_CHUNKS) {
        dropOldest(queue);
        sessionStream.droppedWhileDraining =
          (sessionStream.droppedWhileDraining ?? 0) + 1;
        if (sessionStream.droppedWhileDraining % 50 === 1) {
          this.logger.warn(
            `gRPC audio backpressure for session ${sessionStream.sessionId}: dropped ${sessionStream.droppedWhileDraining} oldest chunk(s)`,
          );
        }
      }
      return;
    }
    sessionStream.sequenceNumber += 1;
    const chunk: AudioChunk = {
      data: frame.data,
      sessionId: sessionStream.sessionId,
      sequenceNumber: sessionStream.sequenceNumber,
      isFinal: frame.isFinal,
    };
    if (sessionStream.stream.write(chunk) === false) {
      sessionStream.waitingForDrain = true;
    }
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
   * Also cleans up any associated callbacks.
   */
  endStream(sessionId: string): void {
    // Held frames belong to the turn being closed; never replay them into the
    // next turn's stream.
    this.backoffs.delete(sessionId);
    const sessionStream = this.activeStreams.get(sessionId);
    if (sessionStream) {
      this.logger.log(`Ending gRPC audio stream for session ${sessionId}`);
      sessionStream.stream.end();
      this.activeStreams.delete(sessionId);
      // Clean up callbacks for this stream generation
      for (const key of this.streamCallbacks.keys()) {
        if (key.startsWith(`${sessionId}:`)) {
          this.streamCallbacks.delete(key);
        }
      }
      // Generations come from a global monotonic counter, so nothing needs
      // to be reset here for stale-event detection to keep working.
    }
  }

  /** Call GenerateTTS on the AI Service and stream audio chunks back. */
  generateTTS(
    request: TTSRequest,
    callbacks: Pick<AudioStreamCallbacks, 'onTTSAudio' | 'onError' | 'onEnd'>,
  ): void {
    startTtsStream(
      (req) => this.grpcClient.createTTSStream(req),
      this.activeTtsStreams,
      request,
      callbacks,
      this.logger,
    );
  }

  /** Cancel the in-flight TTS stream (barge-in); true if one was cancelled. */
  cancelTTS(sessionId: string): boolean {
    return cancelTtsStream(this.activeTtsStreams, sessionId, this.logger);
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
      try {
        sessionStream.stream.end();
      } catch {
        // Already closed.
      }
    }
    this.activeStreams.clear();
    for (const sessionId of [...this.activeTtsStreams.keys()]) {
      this.cancelTTS(sessionId);
    }
    this.streamCallbacks.clear();
    this.backoffs.clear();
  }

  /**
   * Handle an AudioResult message from the gRPC response stream.
   * Dispatches to the appropriate callback based on the result type.
   */
  private handleAudioResult(
    sessionId: string,
    streamGeneration: number,
    result: any,
    callbacks: AudioStreamCallbacks,
  ): void {
    // Verify this is still the active stream for this session
    const activeStream = this.activeStreams.get(sessionId);
    if (!activeStream || activeStream.streamGeneration !== streamGeneration) {
      // This is an event from a stale stream - ignore it
      this.logger.debug(
        `Ignoring stale stream result for session ${sessionId} (generation ${streamGeneration} != active ${activeStream?.streamGeneration})`,
      );
      return;
    }

    dispatchAudioResult(sessionId, result, callbacks, this.logger);
  }
}
