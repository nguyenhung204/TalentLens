/**
 * Which container the mic uplink uses (round 4 contract P1).
 *
 * - `pcm_s16le_16k`: raw little-endian int16 mono 16 kHz frames produced by the
 *   AudioWorklet in `public/worklets/pcm-capture-worklet.js`. Default for every
 *   browser that has AudioWorklet (Safari 14.5+, Chrome, Firefox).
 * - `webm_opus`: legacy MediaRecorder path, kept behind
 *   `NEXT_PUBLIC_AUDIO_UPLINK=webm` for rollback and as the fallback when the
 *   worklet cannot load.
 * - `undefined`: MediaRecorder could only produce another container (e.g.
 *   audio/mp4 on an old Safari). The join payload then omits `audioFormat` and
 *   the server keeps its legacy auto-detection.
 */
export type AudioUplinkFormat = 'pcm_s16le_16k' | 'webm_opus';

export type AudioUplinkFlag = 'pcm' | 'webm';

/** Sample rate of the PCM uplink, fixed by the gateway/ai-service contract. */
export const PCM_UPLINK_SAMPLE_RATE = 16_000;

/** `NEXT_PUBLIC_AUDIO_UPLINK` ≠ 'webm' → PCM (default). */
export function readAudioUplinkFlag(
  raw: string | undefined = process.env.NEXT_PUBLIC_AUDIO_UPLINK,
): AudioUplinkFlag {
  return raw?.trim().toLowerCase() === 'webm' ? 'webm' : 'pcm';
}

/** AudioWorklet is required for PCM capture (no ScriptProcessor fallback). */
export function supportsPcmWorklet(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    AudioWorkletNode?: unknown;
    AudioContext?: { prototype?: object };
  };
  if (typeof w.AudioWorkletNode !== 'function') return false;
  const proto = w.AudioContext?.prototype;
  return Boolean(proto && 'audioWorklet' in proto);
}

/** Format chosen before any capture runs: flag + capability. */
export function resolveAudioUplinkFormat(
  flag: AudioUplinkFlag = readAudioUplinkFlag(),
  pcmSupported: boolean = supportsPcmWorklet(),
): AudioUplinkFormat {
  return flag === 'pcm' && pcmSupported ? 'pcm_s16le_16k' : 'webm_opus';
}

/**
 * Runtime override: the worklet module failed to load (CSP, 404, old engine)
 * or the legacy recorder could only produce mp4. The socket listens and
 * re-joins so the server stream is reopened with the real format.
 */
let runtimeOverride: { format: AudioUplinkFormat | undefined } | null = null;
const listeners = new Set<() => void>();

export function getActiveUplinkFormat(): AudioUplinkFormat | undefined {
  return runtimeOverride ? runtimeOverride.format : resolveAudioUplinkFormat();
}

/** Record the format the recorder actually produces; notifies on change. */
export function setActiveUplinkFormat(format: AudioUplinkFormat | undefined): void {
  const previous = getActiveUplinkFormat();
  runtimeOverride = { format };
  if (previous === format) return;
  listeners.forEach((listener) => listener());
}

export function subscribeUplinkFormat(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper: forget any runtime override. */
export function resetUplinkFormatForTests(): void {
  runtimeOverride = null;
  listeners.clear();
}
