import { LOW_INPUT_FLOOR_RMS } from './low-input-level';

/**
 * Pre-interview mic check: the candidate must say one sentence loud enough
 * for the server's speech gate before the step passes (audit fix #5 — it
 * used to pass as soon as the mic opened).
 *
 * MIN_SPEECH_RMS ≈ −38 dBFS sits a little above the server's inference floor
 * (infer_min_rms ≈ 350/32768 ≈ 0.011) so audio that passes here is audio the
 * STT will actually transcribe.
 */
export const MIC_CHECK_MIN_SPEECH_RMS = 0.012;
/** Cumulative loud-enough speech needed (≈ one short sentence). */
export const MIC_CHECK_REQUIRED_SPEECH_MS = 1_200;
/** Quiet-but-present speech for this long shows the "speak up" hint. */
export const MIC_CHECK_QUIET_HINT_MS = 2_000;
const MAX_FRAME_MS = 250;

export type MicCheckPhase = 'listening' | 'too_quiet' | 'passed';

export interface MicCheckState {
  speechMs: number;
  quietMs: number;
  phase: MicCheckPhase;
}

export const INITIAL_MIC_CHECK: MicCheckState = {
  speechMs: 0,
  quietMs: 0,
  phase: 'listening',
};

export function advanceMicCheck(
  state: MicCheckState,
  inputRms: number,
  deltaMs: number,
): MicCheckState {
  if (state.phase === 'passed') return state;
  const dt = Math.max(0, Math.min(MAX_FRAME_MS, deltaMs));
  if (inputRms >= MIC_CHECK_MIN_SPEECH_RMS) {
    const speechMs = state.speechMs + dt;
    return {
      speechMs,
      quietMs: state.quietMs,
      phase: speechMs >= MIC_CHECK_REQUIRED_SPEECH_MS ? 'passed' : state.phase,
    };
  }
  if (inputRms >= LOW_INPUT_FLOOR_RMS) {
    const quietMs = state.quietMs + dt;
    return {
      speechMs: state.speechMs,
      quietMs,
      phase: quietMs >= MIC_CHECK_QUIET_HINT_MS ? 'too_quiet' : state.phase,
    };
  }
  return state;
}

/** 0..1 progress toward a passed check. */
export function micCheckProgress(state: MicCheckState): number {
  return Math.min(1, state.speechMs / MIC_CHECK_REQUIRED_SPEECH_MS);
}
