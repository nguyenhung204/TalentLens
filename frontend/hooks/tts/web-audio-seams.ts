import {
  TTS_OUTPUT_GAIN,
  TTS_SEAM_FADE_SEC,
  planTailFade,
  resolveOutputGain,
} from '@/lib/tts-gapless-schedule';
import { configurePlayAndRecordSession, hasAudioSessionApi } from '@/lib/audio/audio-session';

/**
 * VieNeu streams 48 kHz. Running the context at the source rate lets the
 * browser resample once at the output stage instead of per AudioBuffer, which
 * can leave tiny discontinuities at every buffer seam.
 *
 * Not on WebKit (detected by its Audio Session API): forcing a rate that
 * differs from the hardware route (44.1 kHz speakers, Bluetooth) glitches or
 * speeds up playback there, so Safari keeps its native rate.
 */
const PREFERRED_CONTEXT_SAMPLE_RATE = 48_000;

type AudioContextCtor = typeof AudioContext;

export interface TtsAudioGraph {
  context: AudioContext;
  output: GainNode;
}

/** Fade-out armed on the tail of the last scheduled buffer. */
export interface TailFade {
  param: AudioParam;
  fadeStartSec: number;
}

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const browserWindow = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return browserWindow.AudioContext ?? browserWindow.webkitAudioContext ?? null;
}

/** Context + clip-safe output gain, or null when Web Audio is unavailable. */
export function shouldForceContextSampleRate(): boolean {
  return !hasAudioSessionApi();
}

export function createTtsAudioGraph(): TtsAudioGraph | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  configurePlayAndRecordSession();
  try {
    let context: AudioContext | null = null;
    if (shouldForceContextSampleRate()) {
      try {
        context = new Ctor({ sampleRate: PREFERRED_CONTEXT_SAMPLE_RATE });
      } catch (error) {
        console.warn('[TTS Web Audio] 48 kHz context rejected — using native rate', error);
      }
    }
    context ??= new Ctor();
    const output = context.createGain();
    output.gain.value = resolveOutputGain(TTS_OUTPUT_GAIN);
    output.connect(context.destination);
    return { context, output };
  } catch {
    return null;
  }
}

/** Linear fade-in when resuming after the previous tail faded out. */
export function applyMicroFade(pcm: Float32Array, sampleRate: number): void {
  const fadeSamples = Math.min(pcm.length, Math.floor(sampleRate * TTS_SEAM_FADE_SEC));
  for (let i = 0; i < fadeSamples; i++) {
    pcm[i] = pcm[i]! * (i / fadeSamples);
  }
}

/**
 * A new buffer is chained after one whose tail fade is armed. In time ->
 * cancel the fade; too late to cancel -> let it finish and return true so the
 * caller fades the new buffer in (the seam dips instead of clicking).
 */
export function settlePreviousTail(previous: TailFade | null, nowSec: number): boolean {
  if (!previous) return false;
  if (planTailFade(nowSec, previous.fadeStartSec) === 'cancel') {
    previous.param.cancelScheduledValues(0);
    previous.param.setValueAtTime(1, nowSec);
    return false;
  }
  return true;
}

/** Arm an 8 ms fade-out at the end of a buffer in case the stream runs dry. */
export function armTailFade(fade: GainNode, endSec: number, durationSec: number): TailFade | null {
  if (durationSec <= 2 * TTS_SEAM_FADE_SEC) return null;
  const fadeStartSec = endSec - TTS_SEAM_FADE_SEC;
  fade.gain.setValueAtTime(1, fadeStartSec);
  fade.gain.linearRampToValueAtTime(0, endSec);
  return { param: fade.gain, fadeStartSec };
}
