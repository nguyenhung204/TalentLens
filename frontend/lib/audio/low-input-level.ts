/**
 * "You are speaking too quietly" detector (audit fix #5, contract #6:
 * low_input_level ≥ 8 s → info).
 *
 * Fed with the raw (pre-gate) mic RMS every meter tick. A frame is
 * - silence when RMS < LOW_INPUT_FLOOR_RMS (nobody is talking),
 * - quiet speech when FLOOR ≤ RMS < LOW_INPUT_OK_RMS,
 * - normal speech when RMS ≥ LOW_INPUT_OK_RMS.
 * An episode starts after LOW_INPUT_MIN_MS of quiet speech in which normal
 * speech stayed under LOW_INPUT_MAX_LOUD_FRACTION. Pauses between words do
 * not reset it; a pause longer than LOW_INPUT_SILENCE_RESET_MS does.
 */

/** ≈ −52 dBFS: below this the frame is treated as silence / room tone. */
export const LOW_INPUT_FLOOR_RMS = 0.0025;
/** ≈ −34 dBFS: comfortable speech level after browser AGC. */
export const LOW_INPUT_OK_RMS = 0.02;
export const LOW_INPUT_MIN_MS = 8_000;
export const LOW_INPUT_SILENCE_RESET_MS = 4_000;
/** Share of normal-level frames tolerated inside a quiet episode. */
export const LOW_INPUT_MAX_LOUD_FRACTION = 0.1;
/** Sustained normal speech that ends an active episode. */
export const LOW_INPUT_RECOVER_MS = 1_500;
/** Frame deltas above this (throttled tab) are clamped. */
const MAX_FRAME_MS = 250;

export type LowInputTransition =
  | { kind: 'start'; durationMs: number }
  | { kind: 'end'; durationMs: number }
  | null;

export class LowInputLevelDetector {
  private quietMs = 0;
  private loudMs = 0;
  private silenceMs = 0;
  private recoverMs = 0;
  private active = false;

  get isActive(): boolean {
    return this.active;
  }

  /** Feed one frame; returns a transition when the episode starts or ends. */
  update(rms: number, deltaMs: number): LowInputTransition {
    const dt = Math.max(0, Math.min(MAX_FRAME_MS, deltaMs));
    if (rms < LOW_INPUT_FLOOR_RMS) {
      this.silenceMs += dt;
      if (this.silenceMs >= LOW_INPUT_SILENCE_RESET_MS) {
        return this.resetEpisode();
      }
      return null;
    }
    this.silenceMs = 0;

    if (rms >= LOW_INPUT_OK_RMS) {
      this.loudMs += dt;
      if (this.active) {
        this.recoverMs += dt;
        if (this.recoverMs >= LOW_INPUT_RECOVER_MS) return this.resetEpisode();
      }
      return null;
    }

    this.quietMs += dt;
    this.recoverMs = 0;
    if (this.active) return null;
    const total = this.quietMs + this.loudMs;
    if (
      this.quietMs >= LOW_INPUT_MIN_MS &&
      this.loudMs / total <= LOW_INPUT_MAX_LOUD_FRACTION
    ) {
      this.active = true;
      return { kind: 'start', durationMs: Math.round(this.quietMs) };
    }
    return null;
  }

  /** Mic paused (TTS / processing): close any episode without judging. */
  reset(): LowInputTransition {
    return this.resetEpisode();
  }

  private resetEpisode(): LowInputTransition {
    const wasActive = this.active;
    const durationMs = Math.round(this.quietMs);
    this.quietMs = 0;
    this.loudMs = 0;
    this.silenceMs = 0;
    this.recoverMs = 0;
    this.active = false;
    return wasActive ? { kind: 'end', durationMs } : null;
  }
}
