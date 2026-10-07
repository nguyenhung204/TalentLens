/**
 * Mic → gateway uplink across socket reconnects.
 *
 * Constraints it enforces:
 * - Never hand `audio:chunk` to socket.io while the socket is down or the
 *   session is not (re)joined: socket.io would buffer it and flush it BEFORE
 *   `session:join` on reconnect, and the gateway rejects audio from a socket
 *   that has not joined.
 * - Each new connection must start with a WebM segment header. On disconnect
 *   the recorder segment is restarted immediately, so the speech captured
 *   while offline is a self-contained segment that can be flushed (in order)
 *   right after the join is acknowledged — nothing the candidate says during a
 *   short blip is lost.
 * - The offline buffer is bounded; on overflow it is discarded and a fresh
 *   segment is started at join time (header-less data is never sent).
 */

export const OFFLINE_AUDIO_MAX_BYTES = 768 * 1024;
/** ~20s of 250ms Opus timeslices. */
export const OFFLINE_AUDIO_MAX_CHUNKS = 80;

export interface AudioUplinkDeps {
  /** Emit one chunk; returns false when the socket is not connected+joined. */
  send: (buffer: ArrayBuffer) => boolean;
  /** Close the current recorder segment and start a new one (new header). */
  restartSegment: () => void;
  /** Half-duplex gate (TTS playing / answer processing → do not forward). */
  canForward: () => boolean;
  onOverflow?: (droppedBytes: number) => void;
}

export class AudioUplink {
  private joined = false;
  private buffer: ArrayBuffer[] = [];
  private bufferedBytes = 0;
  /** True while the offline buffer starts at a segment header. */
  private bufferValid = true;
  private needsRestart = false;
  private segmentEpoch = 0;

  private deps: AudioUplinkDeps;

  constructor(deps: Partial<AudioUplinkDeps> = {}) {
    this.deps = {
      send: () => false,
      restartSegment: () => undefined,
      canForward: () => true,
      ...deps,
    };
  }

  /** Late-bind collaborators (the socket/recorder are created after this). */
  configure(deps: Partial<AudioUplinkDeps>): void {
    this.deps = { ...this.deps, ...deps };
  }

  /** Snapshot this synchronously when the recorder hands over a Blob. */
  get epoch(): number {
    return this.segmentEpoch;
  }

  get isJoined(): boolean {
    return this.joined;
  }

  get pendingChunks(): number {
    return this.buffer.length;
  }

  /**
   * Forward or buffer one chunk. `epoch` is the value of `this.epoch` when the
   * chunk was produced; chunks from a segment that predates the last
   * disconnect are header-less continuations and are dropped.
   */
  push(buffer: ArrayBuffer, epoch: number): void {
    if (epoch !== this.segmentEpoch) return;
    if (!this.deps.canForward()) {
      if (!this.joined) {
        // A gap inside the offline segment: whatever follows is no longer
        // decodable from the buffered header. Start clean after the join.
        this.clearBuffer();
        this.bufferValid = false;
        this.needsRestart = true;
      }
      return;
    }
    if (this.joined) {
      if (this.deps.send(buffer)) return;
      // The transport dropped before the disconnect event reached us. This
      // chunk continues the old segment; onDisconnected restarts it.
      return;
    }
    if (!this.bufferValid) return;
    if (
      this.bufferedBytes + buffer.byteLength > OFFLINE_AUDIO_MAX_BYTES ||
      this.buffer.length >= OFFLINE_AUDIO_MAX_CHUNKS
    ) {
      const dropped = this.bufferedBytes + buffer.byteLength;
      console.warn('[audio-uplink] offline audio buffer full — discarding', {
        droppedBytes: dropped,
      });
      this.clearBuffer();
      this.bufferValid = false;
      this.needsRestart = true;
      this.deps.onOverflow?.(dropped);
      return;
    }
    this.buffer.push(buffer);
    this.bufferedBytes += buffer.byteLength;
  }

  /** Socket transport dropped. Start a fresh segment for the offline buffer. */
  onDisconnected(): void {
    this.joined = false;
    this.segmentEpoch += 1;
    this.clearBuffer();
    this.bufferValid = true;
    this.needsRestart = false;
    this.deps.restartSegment();
  }

  /** `session:join` acknowledged on the (new) connection. */
  onJoined(): void {
    this.joined = true;
    const pending = this.buffer;
    this.clearBuffer();
    let mustRestart = this.needsRestart;
    this.needsRestart = false;
    if (pending.length > 0) {
      if (this.bufferValid && this.deps.canForward()) {
        for (const chunk of pending) {
          if (!this.deps.send(chunk)) {
            mustRestart = true;
            break;
          }
        }
      } else {
        // Buffered audio is not forwardable now; the live segment continues
        // after it, so it must restart to carry its own header.
        mustRestart = true;
      }
    }
    this.bufferValid = false;
    if (mustRestart) {
      this.segmentEpoch += 1;
      this.deps.restartSegment();
    }
  }

  reset(): void {
    this.joined = false;
    this.segmentEpoch += 1;
    this.clearBuffer();
    this.bufferValid = true;
    this.needsRestart = false;
  }

  private clearBuffer(): void {
    this.buffer = [];
    this.bufferedBytes = 0;
  }
}
