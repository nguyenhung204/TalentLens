import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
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

/** One audio frame waiting to be written to a gRPC stream. */
interface PendingAudio {
  data: Buffer;
  isFinal: boolean;
}

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/** Max frames held per session while backing off or waiting for 'drain'. */
const MAX_QUEUED_CHUNKS = envInt('AUDIO_STREAM_MAX_QUEUED_CHUNKS', 64);
const STREAM_BACKOFF_BASE_MS = 250;
const STREAM_BACKOFF_MAX_MS = 5_000;
const GRPC_STATUS_CANCELLED = 1;

/** Per-session reconnect backoff after a stream error. */
interface StreamBackoff {
  failures: number;
  until: number;
  /** Frames received during the backoff window, replayed on reconnect. */
  pending: PendingAudio[];
  dropped: number;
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
        this.enterBackoff(sessionId, sessionStream.queue ?? []);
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
      this.holdFrame(backoff, frame, sessionId);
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
      const entry = this.enterBackoff(sessionId, [frame]);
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
        this.dropOldest(queue);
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

  private enterBackoff(
    sessionId: string,
    frames: PendingAudio[],
  ): StreamBackoff {
    const entry = this.backoffs.get(sessionId) ?? {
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
    for (const frame of frames) this.holdFrame(entry, frame, sessionId);
    this.backoffs.set(sessionId, entry);
    return entry;
  }

  private holdFrame(
    entry: StreamBackoff,
    frame: PendingAudio,
    sessionId: string,
  ): void {
    entry.pending.push(frame);
    if (entry.pending.length > MAX_QUEUED_CHUNKS) {
      this.dropOldest(entry.pending);
      entry.dropped += 1;
      if (entry.dropped % 50 === 1) {
        this.logger.warn(
          `Audio stream backoff for session ${sessionId}: dropped ${entry.dropped} oldest chunk(s)`,
        );
      }
    }
  }

  /** Drop the oldest non-final frame (an isFinal marker must survive). */
  private dropOldest(queue: PendingAudio[]): void {
    const index = queue.findIndex((frame) => !frame.isFinal);
    queue.splice(index === -1 ? 0 : index, 1);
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
