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
