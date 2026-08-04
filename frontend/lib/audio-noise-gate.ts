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
/** RMS threshold after time-domain centering; tuned below speech, above fan hum. */
export const NOISE_GATE_THRESHOLD = 0.02;
/** Closed-gate residual gain (not hard mute — avoids zipper artifacts). */
export const NOISE_GATE_CLOSED_GAIN = 0.02;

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
  /** Normalized 0–1 level from the gated path (for UI meters). */
  getLevel: () => number;
  dispose: () => void;
}

type AudioContextCtor = typeof AudioContext;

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

  const audioContext = new Ctor();
  if (audioContext.state === 'suspended') {
    await audioContext.resume().catch(() => undefined);
  }

  const source = audioContext.createMediaStreamSource(rawStream);
  const gateGain = audioContext.createGain();
  gateGain.gain.value = 1;

  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;

  const destination = audioContext.createMediaStreamDestination();

  source.connect(gateGain);
  gateGain.connect(destination);
  // Meter pre-gate so UI still reacts to quiet speech while deciding to open.
  source.connect(analyser);

  const timeData = new Uint8Array(analyser.fftSize);
  let open = true;
  let msBelow = 0;
  let lastLevel = 0;
  let rafId = 0;
  let disposed = false;
  let lastFrameMs = performance.now();

  const applyGateTarget = (nextOpen: boolean) => {
    const target = nextOpen ? 1 : NOISE_GATE_CLOSED_GAIN;
    const now = audioContext.currentTime;
    const current = gateGain.gain.value;
    gateGain.gain.cancelScheduledValues(now);
    gateGain.gain.setValueAtTime(current, now);
    const durationSec = nextOpen
      ? NOISE_GATE_ATTACK_MS / 1000
      : NOISE_GATE_RELEASE_MS / 1000;
    gateGain.gain.linearRampToValueAtTime(target, now + durationSec);
  };

  const tick = () => {
    if (disposed) return;
    const nowMs = performance.now();
    const deltaMs = Math.min(48, Math.max(0, nowMs - lastFrameMs));
    lastFrameMs = nowMs;

    analyser.getByteTimeDomainData(timeData);
    const rms = computeRmsFromTimeDomain(timeData);
    lastLevel = Math.min(1, rms * 4);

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

    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  return {
    processedStream: destination.stream,
    audioContext,
    getLevel: () => lastLevel,
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      try {
        source.disconnect();
        gateGain.disconnect();
        analyser.disconnect();
      } catch {
        // already disconnected
      }
      void audioContext.close().catch(() => undefined);
    },
  };
}
