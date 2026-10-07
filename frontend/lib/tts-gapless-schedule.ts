/**
 * Gapless TTS playback: schedule each decoded buffer on the AudioContext
 * timeline so sentence N+1 starts exactly when sentence N ends — no
 * `onended` → Event Loop gap between chunks.
 */

export function computeGaplessStart(
  audioContextCurrentTime: number,
  scheduledEndTime: number,
): number {
  return Math.max(audioContextCurrentTime, scheduledEndTime);
}

export function nextScheduledEnd(
  startTime: number,
  bufferDuration: number,
): number {
  return startTime + bufferDuration;
}

/**
 * Adaptive jitter buffer for streamed TTS. Start at the base prebuffer; each
 * underrun (playback drained while the stream was still open) grows the target
 * so the next prime absorbs more network jitter, and every clean stream decays
 * it slowly back toward the base.
 */
export const TTS_PREBUFFER_BASE_SEC = 0.6;
export const TTS_PREBUFFER_MAX_SEC = 1.5;
export const TTS_PREBUFFER_UNDERRUN_STEP_SEC = 0.3;
export const TTS_PREBUFFER_DECAY_STEP_SEC = 0.1;

export type PrebufferEvent = 'underrun' | 'clean_stream';

export function adaptPrebufferTarget(
  currentSec: number,
  event: PrebufferEvent,
): number {
  const current = Number.isFinite(currentSec)
    ? currentSec
    : TTS_PREBUFFER_BASE_SEC;
  const next =
    event === 'underrun'
      ? current + TTS_PREBUFFER_UNDERRUN_STEP_SEC
      : current - TTS_PREBUFFER_DECAY_STEP_SEC;
  const clamped = Math.min(
    TTS_PREBUFFER_MAX_SEC,
    Math.max(TTS_PREBUFFER_BASE_SEC, next),
  );
  // Avoid float drift (0.6 + 0.3 - 0.1 …) accumulating in the target.
  return Math.round(clamped * 1000) / 1000;
}
