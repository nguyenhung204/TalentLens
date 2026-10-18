import type { MicHealthEvent } from '@/lib/audio/mic-health-events';
import type { MicSignalReport } from './use-proctor-reporter';

/**
 * Maps a recorder mic-health event (R4-T1a) onto a proctoring mic signal
 * (R4-T1b). Recovery events are UI-only and map to null.
 */
export function micHealthToSignal(
  event: MicHealthEvent,
  questionIndex?: number,
): MicSignalReport | null {
  switch (event.type) {
    case 'low_input_level':
      // The detector fires after the quiet stretch, so the episode began earlier.
      return {
        signal: 'low_input_level',
        phase: event.phase,
        atWallMs: event.phase === 'start' ? event.atMs - event.durationMs : event.atMs,
        questionIndex,
      };
    case 'mic_muted':
      return { signal: 'mic_muted', phase: event.phase, atWallMs: event.atMs, questionIndex };
    case 'mic_ended':
      return { signal: 'mic_ended', phase: 'start', atWallMs: event.atMs, questionIndex };
    default:
      return null;
  }
}
