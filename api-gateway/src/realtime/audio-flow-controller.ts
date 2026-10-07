import { Logger } from '@nestjs/common';

/**
 * Flow control state from the AI Service gRPC stream.
 * READY: forward audio chunks immediately to AI Service.
 * WAIT: buffer audio chunks locally until READY is received.
 */
export enum FlowState {
  READY = 'READY',
  WAIT = 'WAIT',
}

/**
 * A buffered audio chunk with metadata for overflow management.
 */
export interface BufferedChunk {
  data: Buffer;
  timestamp: number;
}

/**
 * Callback interface for events emitted by the AudioFlowController.
 */
export interface AudioFlowCallbacks {
  /** Called when a chunk should be forwarded to the AI Service (state is READY). */
  onForward: (chunk: Buffer) => void;
  /** Called when buffer overflow occurs and oldest chunks are dropped. */
  onDataLoss: (droppedBytes: number) => void;
  /** Called when no audio chunks are received for > inactivity timeout. */
  onInactivityDisconnect: () => void;
  /** Called when audio resumes after an inactivity mark (optional). */
  onActivityResume?: () => void;
}

const configuredMaxBuffer = Number(process.env.AUDIO_FLOW_MAX_BUFFER_BYTES);

/**
 * Maximum WAIT-state buffer size in bytes per session (default 2MB, about a
 * minute of 16kHz PCM16 and far more of compressed audio). 10MB per session
 * made a few hundred stalled sessions enough to exhaust the heap.
 * Override with AUDIO_FLOW_MAX_BUFFER_BYTES.
 */
export const MAX_BUFFER_SIZE =
  Number.isFinite(configuredMaxBuffer) && configuredMaxBuffer > 0
    ? Math.floor(configuredMaxBuffer)
    : 2 * 1024 * 1024;

/**
 * Inactivity timeout in milliseconds.
 * Half-duplex pauses the mic during TTS (~few seconds); 5s was too aggressive
 * and flipped the UI to "Disconnected" mid-interview.
 */
export const INACTIVITY_TIMEOUT_MS = 45_000;

/**
 * AudioFlowController manages audio buffering and flow control for a single session.
 *
 * State machine:
 * - READY: Forward incoming audio chunks immediately to the AI Service.
 * - WAIT: Buffer incoming audio chunks locally.
 *
 * When the AI Service sends a WAIT signal, the controller transitions to WAIT state
 * and buffers all incoming chunks. When READY is received, buffered chunks are
 * forwarded in order and the controller resumes immediate forwarding.
 *
 * Buffer overflow: If the buffer exceeds MAX_BUFFER_SIZE, the oldest chunks are dropped
 * until under the limit, and a data_loss notification is emitted.
 *
 * Inactivity: If no audio:chunk is received for > 5 seconds, a disconnection
 * notification is emitted.
 */
export class AudioFlowController {
  private state: FlowState = FlowState.READY;
  private buffer: BufferedChunk[] = [];
  private currentBufferSize = 0;
  private lastChunkTimestamp: number = 0;
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  private inactivityPaused = false;
  private markedInactive = false;
  private readonly logger = new Logger(AudioFlowController.name);
  private disposed = false;

  constructor(
    private readonly sessionId: string,
    private readonly callbacks: AudioFlowCallbacks,
  ) {}

  /**
   * Get the current flow control state.
   */
  getState(): FlowState {
    return this.state;
  }

  /**
   * Get the current buffer size in bytes.
   */
  getBufferSize(): number {
    return this.currentBufferSize;
  }

  /**
   * Get the number of buffered chunks.
   */
  getBufferedChunkCount(): number {
    return this.buffer.length;
  }

  /**
   * Get the timestamp of the last received chunk.
   */
  getLastChunkTimestamp(): number {
    return this.lastChunkTimestamp;
  }

  /**
   * Handle an incoming audio chunk from the client.
   * If state is READY, forward immediately. If WAIT, buffer the chunk.
   */
  handleChunk(chunk: Buffer): void {
    if (this.disposed) {
      return;
    }

    const now = Date.now();
    this.lastChunkTimestamp = now;
    // Mic resumed after intentional TTS pause — clear "Disconnected" UI.
    if (this.markedInactive) {
      this.markedInactive = false;
      this.callbacks.onActivityResume?.();
    }
    this.resetInactivityTimer();

    if (this.state === FlowState.READY) {
      this.callbacks.onForward(chunk);
    } else {
      this.addToBuffer(chunk, now);
    }
  }

  /**
   * Handle a flow control signal from the AI Service.
   * Transitions the state machine and flushes buffer when transitioning to READY.
   */
  handleFlowSignal(signal: FlowState): void {
    if (this.disposed) {
      return;
    }

    const previousState = this.state;
    this.state = signal;

    this.logger.debug(
      `Session ${this.sessionId}: flow state ${previousState} -> ${signal}`,
    );

    // When transitioning from WAIT to READY, flush the buffer
    if (previousState === FlowState.WAIT && signal === FlowState.READY) {
      this.flushBuffer();
    }
  }

  /**
   * Start the inactivity detection timer.
   * Should be called when the audio stream begins.
   */
  startInactivityDetection(): void {
    if (this.disposed) {
      return;
    }
    this.inactivityPaused = false;
    this.markedInactive = false;
    this.lastChunkTimestamp = Date.now();
    this.resetInactivityTimer();
  }

  /**
   * Pause inactivity detection (e.g. while TTS plays and FE stops MediaRecorder).
   */
  pauseInactivityDetection(): void {
    this.inactivityPaused = true;
    this.clearInactivityTimer();
  }

  /**
   * Resume inactivity detection after an intentional pause.
   */
  resumeInactivityDetection(): void {
    if (this.disposed) {
      return;
    }
    this.inactivityPaused = false;
    this.lastChunkTimestamp = Date.now();
    this.markedInactive = false;
    this.resetInactivityTimer();
  }

  /**
   * Dispose of the controller and clean up timers.
   */
  dispose(): void {
    this.disposed = true;
    this.clearInactivityTimer();
    this.buffer = [];
    this.currentBufferSize = 0;
  }

  /**
   * Add a chunk to the buffer, managing overflow if necessary.
   */
  private addToBuffer(chunk: Buffer, timestamp: number): void {
    const chunkSize = chunk.length;

    if (chunkSize > MAX_BUFFER_SIZE) {
      // Could never fit; keeping it would break the memory bound.
      this.logger.warn(
        `Session ${this.sessionId}: dropping oversized chunk (${chunkSize} bytes)`,
      );
      this.callbacks.onDataLoss(chunkSize);
      return;
    }

    // Check if adding this chunk would exceed the max buffer size
    if (this.currentBufferSize + chunkSize > MAX_BUFFER_SIZE) {
      this.handleOverflow(chunkSize);
    }

    this.buffer.push({ data: chunk, timestamp });
    this.currentBufferSize += chunkSize;
  }

  /**
   * Handle buffer overflow by dropping oldest chunks until there's room.
   * Emits a data_loss notification with the total bytes dropped.
   */
  private handleOverflow(incomingChunkSize: number): void {
    let droppedBytes = 0;

    // Drop oldest chunks until we have room for the incoming chunk
    while (
      this.buffer.length > 0 &&
      this.currentBufferSize + incomingChunkSize > MAX_BUFFER_SIZE
    ) {
      const dropped = this.buffer.shift()!;
      const droppedSize = dropped.data.length;
      this.currentBufferSize -= droppedSize;
      droppedBytes += droppedSize;
    }

    if (droppedBytes > 0) {
      this.logger.warn(
        `Session ${this.sessionId}: buffer overflow, dropped ${droppedBytes} bytes`,
      );
      this.callbacks.onDataLoss(droppedBytes);
    }
  }

  /**
   * Flush all buffered chunks by forwarding them in order.
   */
  private flushBuffer(): void {
    const chunksToForward = this.buffer;
    this.buffer = [];
    this.currentBufferSize = 0;

    for (const buffered of chunksToForward) {
      this.callbacks.onForward(buffered.data);
    }

    if (chunksToForward.length > 0) {
      this.logger.debug(
        `Session ${this.sessionId}: flushed ${chunksToForward.length} buffered chunks`,
      );
    }
  }

  /**
   * Reset the inactivity timer. Called each time a chunk is received.
   */
  private resetInactivityTimer(): void {
    this.clearInactivityTimer();
    if (this.inactivityPaused || this.disposed) {
      return;
    }

    this.inactivityTimer = setTimeout(() => {
      if (!this.disposed && !this.inactivityPaused) {
        this.markedInactive = true;
        this.logger.warn(
          `Session ${this.sessionId}: inactivity timeout (>${INACTIVITY_TIMEOUT_MS}ms since last chunk)`,
        );
        this.callbacks.onInactivityDisconnect();
      }
    }, INACTIVITY_TIMEOUT_MS);
  }

  /**
   * Clear the inactivity timer.
   */
  private clearInactivityTimer(): void {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
  }
}
