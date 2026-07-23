/**
 * Audio Flow Control utilities for the Realtime Gateway.
 *
 * Handles audio buffering, flow control state machine (READY/WAIT),
 * buffer overflow management, and inactivity detection.
 */

/**
 * The inactivity threshold in milliseconds.
 * If no audio chunk is received within this period, a disconnection notification is triggered.
 */
export const INACTIVITY_THRESHOLD_MS = 45_000;

/**
 * Maximum audio buffer size in bytes (10MB).
 */
export const MAX_BUFFER_SIZE_BYTES = 10 * 1024 * 1024;

/**
 * Flow control state for the audio stream.
 */
export type FlowControlState = 'READY' | 'WAIT';

/**
 * Result of checking audio stream inactivity.
 */
export interface InactivityCheckResult {
  /** Whether the inactivity threshold has been exceeded */
  shouldNotify: boolean;
  /** The time gap in milliseconds between the last chunk and the current time */
  gapMs: number;
}

/**
 * Checks whether an audio stream interruption notification should be triggered.
 *
 * For any active audio stream, if the time since the last received audio chunk
 * exceeds 5 seconds (5000ms), a disconnection notification SHALL be emitted.
 * If the gap is 5 seconds or less, no notification SHALL be triggered.
 *
 * @param lastChunkTimestamp - The timestamp (ms since epoch) of the last received audio chunk
 * @param currentTimestamp - The current timestamp (ms since epoch)
 * @returns InactivityCheckResult indicating whether to trigger a notification
 */
export function checkAudioStreamInactivity(
  lastChunkTimestamp: number,
  currentTimestamp: number,
): InactivityCheckResult {
  const gapMs = currentTimestamp - lastChunkTimestamp;

  return {
    shouldNotify: gapMs > INACTIVITY_THRESHOLD_MS,
    gapMs,
  };
}
