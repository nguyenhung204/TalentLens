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
 * so the re-prime absorbs more jitter. The learned target carries over to the
 * next stream of the session and only decays after clean streams: on a TTS
 * host slower than real time every utterance would otherwise stall again
 * mid-sentence (heard as "khựng"), while a fast host stays at the base.
 */
export const TTS_PREBUFFER_BASE_SEC = 0.6;
export const TTS_PREBUFFER_MAX_SEC = 3.0;
export const TTS_PREBUFFER_UNDERRUN_STEP_SEC = 0.3;
export const TTS_PREBUFFER_DECAY_STEP_SEC = 0.1;
/**
 * Starting target for the first stream of a session (the long greeting, before
 * anything was learned). Live e2e: at the 0.6 s base the 24 s greeting stalled
 * once (646 ms) and every later stream was clean. Decays to the base after
 * clean streams.
 */
export const TTS_PREBUFFER_FIRST_STREAM_SEC = 1.2;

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

/**
 * Output gain after the PCM source. The server already peak-normalizes and
 * soft-limits every pack to |x| <= 1.0, so any client gain above 1.0 pushes
 * samples past full scale and the browser hard-clips them (heard as crackle).
 */
export const TTS_OUTPUT_GAIN = 1.0;

/** Clamp a requested gain so a full-scale source can never exceed 1.0. */
export function resolveOutputGain(requested: number): number {
  if (!Number.isFinite(requested) || requested <= 0) return TTS_OUTPUT_GAIN;
  return Math.min(1, requested);
}

/** Peak at the destination for a source peak through the TTS gain chain. */
export function gainChainPeak(sourcePeak: number, requestedGain: number): number {
  const source = Math.min(1, Math.abs(sourcePeak));
  return source * resolveOutputGain(requestedGain);
}

/**
 * Seam fade: when the jitter buffer runs dry the last buffer fades out over
 * this window instead of stopping on a non-zero slope, and the next buffer
 * fades in over the same window.
 */
export const TTS_SEAM_FADE_SEC = 0.008;
/** Main thread vs audio thread guard when cancelling an armed tail fade. */
export const TTS_FADE_CANCEL_GUARD_SEC = 0.02;

export type TailFadePlan = 'cancel' | 'commit';

/**
 * A new buffer is about to be chained after one whose tail fade is armed.
 * Cancel the fade only if it has certainly not started yet; otherwise let it
 * finish and fade the next buffer in (a 16 ms dip instead of a click).
 */
export function planTailFade(
  nowSec: number,
  fadeStartSec: number,
  guardSec: number = TTS_FADE_CANCEL_GUARD_SEC,
): TailFadePlan {
  return nowSec + guardSec < fadeStartSec ? 'cancel' : 'commit';
}

/**
 * Extra wait after the FIRST packet of a stream even when it alone satisfies
 * the prebuffer. Pack 2 lands s2*RTF after pack 1 while pack 1 lasts F
 * seconds, so the first seam needs hold >= s2*RTF - F. With the server's
 * ramped cadence (F = s2 = 0.8 s) that is <= 0 for RTF < 1; the hold covers
 * seam 3 (1.5 s pack) up to RTF ~0.76 and the legacy 0.8/1.5 cadence up to
 * RTF ~0.63. Costs 150 ms of first-audio latency.
 */
export const TTS_FIRST_PACK_HOLD_SEC = 0.15;

export interface PrimeState {
  bufferedSec: number;
  targetSec: number;
  streamOpen: boolean;
  nowMs: number;
  deadlineMs: number;
  holdUntilMs: number;
}

/** Whether buffered packets may start playing. */
export function shouldStartPlayback(state: PrimeState): boolean {
  if (!state.streamOpen) return true;
  if (state.nowMs >= state.deadlineMs) return true;
  return state.bufferedSec >= state.targetSec && state.nowMs >= state.holdUntilMs;
}

export interface SimulatedPacket {
  /** Seconds after the request when the packet reaches the client. */
  arrivalSec: number;
  durationSec: number;
}

export interface PlaybackSimulation {
  startSec: number;
  underruns: number;
  maxGapMs: number;
}

/**
 * Replays a packet arrival trace through the same start rule the Web Audio
 * player uses (base prebuffer + first-pack hold + deadline) and reports
 * underruns at the seams. Re-priming after an underrun is not modelled.
 */
export function simulateStreamPlayback(
  packets: SimulatedPacket[],
  options: {
    prebufferSec?: number;
    holdSec?: number;
    epsilonSec?: number;
  } = {},
): PlaybackSimulation {
  const prebuffer = options.prebufferSec ?? TTS_PREBUFFER_BASE_SEC;
  const hold = options.holdSec ?? TTS_FIRST_PACK_HOLD_SEC;
  const epsilon = options.epsilonSec ?? 0.02;
  const ordered = [...packets].sort((a, b) => a.arrivalSec - b.arrivalSec);
  if (ordered.length === 0) return { startSec: 0, underruns: 0, maxGapMs: 0 };
  const first = ordered[0]!.arrivalSec;
  const deadline = first + Math.max(0.4, prebuffer * 1.4);
  const holdUntil = first + hold;
  const lastArrival = ordered[ordered.length - 1]!.arrivalSec;

  // Candidate start instants: every arrival, the hold expiry, the deadline.
  const instants = [...ordered.map((p) => p.arrivalSec), holdUntil, deadline].sort(
    (a, b) => a - b,
  );
  let startSec = deadline;
  for (const t of instants) {
    const buffered = ordered
      .filter((p) => p.arrivalSec <= t)
      .reduce((sum, p) => sum + p.durationSec, 0);
    if (
      shouldStartPlayback({
        bufferedSec: buffered,
        targetSec: prebuffer,
        streamOpen: t < lastArrival,
        nowMs: t * 1000,
        deadlineMs: deadline * 1000,
        holdUntilMs: holdUntil * 1000,
      })
    ) {
      startSec = t;
      break;
    }
  }

  let scheduledEnd = startSec;
  let underruns = 0;
  let maxGapMs = 0;
  for (const packet of ordered) {
    const now = Math.max(packet.arrivalSec, startSec);
    const gap = now - scheduledEnd;
    if (gap > epsilon) {
      underruns += 1;
      maxGapMs = Math.max(maxGapMs, Math.round(gap * 1000));
    }
    scheduledEnd = Math.max(now, scheduledEnd) + packet.durationSec;
  }
  return { startSec, underruns, maxGapMs };
}
