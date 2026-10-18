import { configurePlayAndRecordSession } from '@/lib/audio/audio-session';

/**
 * Gentle RMS noise gate for interview capture.
 * Suppresses fan/ambient noise while silent; must not clip consonants.
 *
 * ADSR (plan defaults):
 * - Attack 8ms — open immediately when speech starts
 * - Hold 50ms — avoid chatter/clicking
 * - Release 200ms — smooth fade when speech ends
 */

export const NOISE_GATE_ATTACK_MS = 8;
export const NOISE_GATE_HOLD_MS = 50;
export const NOISE_GATE_RELEASE_MS = 200;
/**
 * RMS threshold after time-domain centering ≈ −42 dBFS. The previous 0.02
 * (−34 dBFS) closed the gate on soft-spoken candidates, so their answers
 * reached STT attenuated by 34 dB (audit fix #5). Browser noise suppression
 * already removes most fan hum below this level.
 */
export const NOISE_GATE_THRESHOLD = 0.008;
/**
 * Closed-gate residual gain ≈ −26 dB (not hard mute — avoids zipper
 * artifacts, and a word onset that slips under the threshold stays audible).
 */
export const NOISE_GATE_CLOSED_GAIN = 0.05;
/** RMS → 0..1 meter scale shared by the gate meter and the device check. */
export const LEVEL_METER_SCALE = 4;
/** Analyser window (samples) for the gate RMS / clip detector. */
export const NOISE_GATE_ANALYSER_FFT_SIZE = 1024;
/** Scheduler period while the tab is hidden (rAF does not run there). */
export const NOISE_GATE_HIDDEN_INTERVAL_MS = 50;
/**
 * If two evaluations are further apart than this (timer throttling, busy main
 * thread), the gate cannot judge silence reliably and is held open.
 */
export const NOISE_GATE_MAX_EVAL_GAP_MS = 250;

/**
 * Brick-wall limiter (DynamicsCompressor) applied AFTER the gate so a hot mic /
 * over-eager browser AGC cannot drive the encoder into hard clipping. Peaks are
 * pinned a few dB below full-scale; speech dynamics survive because the knee is
 * hard and only the loudest transients are touched.
 */
export const LIMITER_THRESHOLD_DB = -3;
export const LIMITER_KNEE_DB = 0;
export const LIMITER_RATIO = 20;
export const LIMITER_ATTACK_S = 0.003;
export const LIMITER_RELEASE_S = 0.25;

/**
 * Clip detection thresholds. getByteTimeDomainData centers silence at 128;
 * samples pinned within CLIP_BYTE_MARGIN of a rail (0 / 255) are treated as
 * clipped. The limiter cannot undo clipping already baked into the mic input,
 * so we surface a warning telling the candidate to lower the mic gain.
 */
export const CLIP_BYTE_MARGIN = 0;
/** Fraction of clipped samples in a frame that counts as "this frame clipped". */
export const CLIP_FRAME_FRACTION = 0.05;
/** Smoothed clip score above this (0–1 EMA) flips the clipping flag on. */
export const CLIP_SCORE_ON = 0.3;
/** Hysteresis: score must fall below this to clear the flag. */
export const CLIP_SCORE_OFF = 0.1;
/** EMA smoothing factor per frame for the clip score. */
export const CLIP_EMA_ALPHA = 0.1;
/** A short transient must not trigger an alarming hardware-clipping warning. */
export const CLIP_MIN_PERSIST_MS = 1500;

/** Fraction of samples in a byte time-domain frame pinned near a rail. */
export function computeClipFraction(
  data: Uint8Array,
  margin = CLIP_BYTE_MARGIN,
): number {
  if (data.length === 0) return 0;
  let clipped = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] <= margin || data[i] >= 255 - margin) clipped++;
  }
  return clipped / data.length;
}

/**
 * Pure gate decision used by the RAF loop and unit tests.
 * Hold keeps the gate open briefly after level drops below threshold.
 */
export function nextNoiseGateState(
  level: number,
  currentlyOpen: boolean,
  msBelowThreshold: number,
  threshold = NOISE_GATE_THRESHOLD,
  holdMs = NOISE_GATE_HOLD_MS,
): { open: boolean; msBelowThreshold: number } {
  if (level >= threshold) {
    return { open: true, msBelowThreshold: 0 };
  }
  if (!currentlyOpen) {
    return { open: false, msBelowThreshold };
  }
  const nextBelow = msBelowThreshold + 16; // ~1 RAF frame at 60fps
  if (nextBelow >= holdMs) {
    return { open: false, msBelowThreshold: nextBelow };
  }
  return { open: true, msBelowThreshold: nextBelow };
}

export function computeRmsFromTimeDomain(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const centered = (data[i] - 128) / 128;
    sum += centered * centered;
  }
  return Math.sqrt(sum / data.length);
}

export interface NoiseGatedStream {
  processedStream: MediaStream;
  audioContext: AudioContext;
  /** Last node of the processed chain (post gate + limiter) — PCM tap point. */
  outputNode: AudioNode;
  /**
   * Normalized 0–1 level measured AFTER the gate + limiter, i.e. what is
   * actually sent. A closed gate shows a near-empty meter.
   */
  getLevel: () => number;
  /** Raw (pre-gate) mic RMS of the last frame, for the low-level detector. */
  getInputRms: () => number;
  /** True while the raw mic input is clipping (hot gain) — surface a warning. */
  getClipping: () => boolean;
  dispose: () => void;
}

type AudioContextCtor = typeof AudioContext;

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true;
}

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Wrap a raw mic MediaStream with a GainNode noise gate.
 * Always resumes a suspended AudioContext (autoplay policy).
 */
export async function createNoiseGatedStream(
  rawStream: MediaStream,
): Promise<NoiseGatedStream> {
  const Ctor = getAudioContextCtor();
  if (!Ctor) {
    throw new Error('AudioContext is not supported in this browser');
  }

  configurePlayAndRecordSession();
  const audioContext = new Ctor();
  if (audioContext.state === 'suspended') {
    // A context that stays suspended still builds the graph; the gate fails
    // open and the recorder keeps the mic. Log instead of hiding it.
    await audioContext.resume().catch((error: unknown) => {
      console.warn('[noise-gate] AudioContext resume failed', error);
    });
  }

  const source = audioContext.createMediaStreamSource(rawStream);
  const gateGain = audioContext.createGain();
  gateGain.gain.value = 1;

  // Brick-wall limiter after the gate: stops a hot mic / AGC overshoot from
  // clipping the Opus encoder (root cause of Whisper hallucinating on distortion).
  const limiter = audioContext.createDynamicsCompressor();
  limiter.threshold.value = LIMITER_THRESHOLD_DB;
  limiter.knee.value = LIMITER_KNEE_DB;
  limiter.ratio.value = LIMITER_RATIO;
  limiter.attack.value = LIMITER_ATTACK_S;
  limiter.release.value = LIMITER_RELEASE_S;

  const analyser = audioContext.createAnalyser();
  // ~21ms window @48kHz: a 256-sample (~5ms) snapshot is too short to be a
  // representative RMS for speech onsets and made the gate twitchy.
  analyser.fftSize = NOISE_GATE_ANALYSER_FFT_SIZE;

  // Post-gate meter: the candidate sees what is sent, not the raw mic.
  const outputAnalyser = audioContext.createAnalyser();
  outputAnalyser.fftSize = NOISE_GATE_ANALYSER_FFT_SIZE;

  const destination = audioContext.createMediaStreamDestination();

  source.connect(gateGain);
  gateGain.connect(limiter);
  limiter.connect(destination);
  limiter.connect(outputAnalyser);
  // Gate decision + clip detection need the raw mic level.
  source.connect(analyser);

  const timeData = new Uint8Array(analyser.fftSize);
  const outputData = new Uint8Array(outputAnalyser.fftSize);
  let lastInputRms = 0;
  let open = true;
  let msBelow = 0;
  let lastLevel = 0;
  let clipScore = 0;
  let clipping = false;
  let clipCandidateStartedAt: number | null = null;
  let rafId = 0;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let lastFrameMs = performance.now();

  const applyGateTarget = (nextOpen: boolean) => {
    try {
      const target = nextOpen ? 1 : NOISE_GATE_CLOSED_GAIN;
      const now = audioContext.currentTime;
      const current = gateGain.gain.value;
      gateGain.gain.cancelScheduledValues(now);
      gateGain.gain.setValueAtTime(current, now);
      const durationSec = nextOpen
        ? NOISE_GATE_ATTACK_MS / 1000
        : NOISE_GATE_RELEASE_MS / 1000;
      gateGain.gain.linearRampToValueAtTime(target, now + durationSec);
    } catch {
      // Automation unavailable (context closing) — opening still must win.
      if (nextOpen) {
        try {
          gateGain.gain.value = 1;
        } catch {
          // ignore
        }
      }
    }
  };

  /** Fail-open: whenever we cannot evaluate reliably, let audio through. */
  const forceOpen = () => {
    msBelow = 0;
    if (!open) {
      open = true;
      applyGateTarget(true);
    }
  };

  const evaluate = () => {
    if (disposed) return;
    const nowMs = performance.now();
    const rawDeltaMs = Math.max(0, nowMs - lastFrameMs);
    const deltaMs = Math.min(48, rawDeltaMs);
    lastFrameMs = nowMs;

    try {
      analyser.getByteTimeDomainData(timeData);
    } catch {
      forceOpen();
      return;
    }
    const rms = computeRmsFromTimeDomain(timeData);
    lastInputRms = rms;
    try {
      outputAnalyser.getByteTimeDomainData(outputData);
      lastLevel = Math.min(1, computeRmsFromTimeDomain(outputData) * LEVEL_METER_SCALE);
    } catch {
      lastLevel = 0;
    }

    // Clip score: EMA of "did this frame have a burst of rail-pinned samples".
    // Only true hard-clipping warns the candidate — a merely loud/hot mic that
    // still transcribes fine must not nag; the server-side guards handle the rest.
    const frameClipped = computeClipFraction(timeData) >= CLIP_FRAME_FRACTION;
    clipScore += CLIP_EMA_ALPHA * ((frameClipped ? 1 : 0) - clipScore);
    if (frameClipped) {
      clipCandidateStartedAt ??= nowMs;
    } else {
      clipCandidateStartedAt = null;
    }
    if (
      !clipping &&
      clipScore >= CLIP_SCORE_ON &&
      clipCandidateStartedAt != null &&
      nowMs - clipCandidateStartedAt >= CLIP_MIN_PERSIST_MS
    ) {
      clipping = true;
    } else if (clipping && clipScore <= CLIP_SCORE_OFF) {
      clipping = false;
    }

    // Background tabs throttle timers (≥1s in Chrome). A sparse snapshot cannot
    // tell silence from speech, so never close the gate from one — fail open.
    if (isDocumentHidden() || rawDeltaMs > NOISE_GATE_MAX_EVAL_GAP_MS) {
      forceOpen();
      return;
    }

    const previouslyOpen = open;
    // Drive hold with real frame delta instead of a fixed 16ms assumption.
    if (rms >= NOISE_GATE_THRESHOLD) {
      open = true;
      msBelow = 0;
    } else if (open) {
      msBelow += deltaMs;
      if (msBelow >= NOISE_GATE_HOLD_MS) open = false;
    }

    if (open !== previouslyOpen) {
      applyGateTarget(open);
    }
  };

  const stopScheduling = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (intervalId) clearInterval(intervalId);
    intervalId = null;
  };

  const rafTick = () => {
    rafId = 0;
    if (disposed) return;
    evaluate();
    rafId = requestAnimationFrame(rafTick);
  };

  /**
   * rAF stops entirely in hidden tabs, which used to freeze the gate CLOSED
   * (near-silent audio to STT). Hidden → interval scheduler + fail-open.
   */
  const startScheduling = () => {
    stopScheduling();
    if (disposed) return;
    lastFrameMs = performance.now();
    if (isDocumentHidden() || typeof requestAnimationFrame !== 'function') {
      forceOpen();
      intervalId = setInterval(evaluate, NOISE_GATE_HIDDEN_INTERVAL_MS);
    } else {
      rafId = requestAnimationFrame(rafTick);
    }
  };

  const onVisibilityChange = () => startScheduling();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  startScheduling();

  return {
    processedStream: destination.stream,
    audioContext,
    outputNode: limiter,
    getLevel: () => lastLevel,
    getInputRms: () => lastInputRms,
    getClipping: () => clipping,
    dispose: () => {
      disposed = true;
      stopScheduling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      try {
        source.disconnect();
        gateGain.disconnect();
        limiter.disconnect();
        analyser.disconnect();
        outputAnalyser.disconnect();
      } catch {
        // already disconnected
      }
      void audioContext.close().catch((error: unknown) => {
        console.warn('[noise-gate] AudioContext close failed', error);
      });
    },
  };
}
