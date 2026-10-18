/**
 * Keeps a playback AudioContext running across Safari/iOS lifecycle quirks.
 *
 * - Autoplay policy leaves new contexts `suspended` until a user gesture.
 * - iOS moves a running context to `interrupted` after a call, Siri or an
 *   alarm (and some Safari builds report it as `suspended`).
 *
 * While playback is wanted, every `suspended`/`interrupted` state triggers a
 * resume. If the context is still not running after STUCK_AFTER_MS, or
 * resume() rejects, status becomes `blocked`: the UI shows a
 * "tap to continue listening" button whose click calls `requestResume()`
 * inside a user gesture. Failures are logged, never swallowed.
 */

export const AUDIO_CONTEXT_STUCK_AFTER_MS = 1_500;

export type AudioKeeperStatus = 'idle' | 'running' | 'resuming' | 'blocked';

/** `interrupted` is WebKit-only and missing from the DOM typings. */
type AnyContextState = AudioContextState | 'interrupted';

export interface KeepableContext {
  readonly state: AnyContextState | string;
  resume: () => Promise<void>;
  addEventListener?: (type: 'statechange', listener: () => void) => void;
  removeEventListener?: (type: 'statechange', listener: () => void) => void;
}

export interface AudioContextKeeperOptions {
  /** Whether audio should currently be audible (TTS turn in progress). */
  isWanted?: () => boolean;
  onStatusChange?: (status: AudioKeeperStatus) => void;
  stuckAfterMs?: number;
  log?: (message: string, detail?: unknown) => void;
}

export interface AudioContextKeeper {
  attach: (context: KeepableContext) => void;
  detach: () => void;
  /** Called before scheduling audio / on visibility regain. */
  ensureRunning: () => void;
  /** From a user gesture (tap). Resolves true when the context runs. */
  requestResume: () => Promise<boolean>;
  getStatus: () => AudioKeeperStatus;
  /** Late-bind the "is playback wanted" probe (e.g. from an effect). */
  setWantedProbe: (probe: () => boolean) => void;
}

function needsResume(state: string): boolean {
  return state === 'suspended' || state === 'interrupted';
}

export function createAudioContextKeeper(
  options: AudioContextKeeperOptions,
): AudioContextKeeper {
  const stuckAfterMs = options.stuckAfterMs ?? AUDIO_CONTEXT_STUCK_AFTER_MS;
  const log = options.log ?? ((message, detail) => console.warn(message, detail));
  let isWanted = options.isWanted ?? (() => false);
  let context: KeepableContext | null = null;
  let status: AudioKeeperStatus = 'idle';
  let stuckTimer: ReturnType<typeof setTimeout> | null = null;

  const setStatus = (next: AudioKeeperStatus) => {
    if (next === status) return;
    status = next;
    options.onStatusChange?.(next);
  };

  const clearStuckTimer = () => {
    if (stuckTimer) {
      clearTimeout(stuckTimer);
      stuckTimer = null;
    }
  };

  const markRunningIfSo = () => {
    if (context?.state === 'running') {
      clearStuckTimer();
      setStatus('running');
      return true;
    }
    return false;
  };

  const attemptResume = () => {
    const ctx = context;
    if (!ctx || markRunningIfSo()) return;
    if (ctx.state === 'closed') {
      log('[audio-keeper] context closed — cannot resume');
      setStatus('blocked');
      return;
    }
    if (status !== 'blocked') setStatus('resuming');
    if (!stuckTimer) {
      stuckTimer = setTimeout(() => {
        stuckTimer = null;
        if (context !== ctx || markRunningIfSo()) return;
        if (!isWanted()) return;
        log('[audio-keeper] context stuck', { state: ctx.state });
        setStatus('blocked');
      }, stuckAfterMs);
    }
    ctx.resume().then(
      () => {
        if (context === ctx) markRunningIfSo();
      },
      (error: unknown) => {
        if (context !== ctx) return;
        log('[audio-keeper] resume() rejected', error);
        if (isWanted()) setStatus('blocked');
      },
    );
  };

  const onStateChange = () => {
    const ctx = context;
    if (!ctx) return;
    if (markRunningIfSo()) return;
    if (needsResume(String(ctx.state)) && isWanted()) attemptResume();
  };

  return {
    attach(next) {
      if (context === next) return;
      this.detach();
      context = next;
      next.addEventListener?.('statechange', onStateChange);
      if (!markRunningIfSo()) setStatus('idle');
    },
    detach() {
      clearStuckTimer();
      context?.removeEventListener?.('statechange', onStateChange);
      context = null;
      setStatus('idle');
    },
    ensureRunning() {
      if (!context) return;
      if (markRunningIfSo()) return;
      attemptResume();
    },
    async requestResume() {
      const ctx = context;
      if (!ctx) return false;
      try {
        await ctx.resume();
      } catch (error) {
        log('[audio-keeper] resume from gesture failed', error);
      }
      if (context === ctx && markRunningIfSo()) return true;
      if (context === ctx) setStatus('blocked');
      return false;
    },
    getStatus: () => status,
    setWantedProbe(probe) {
      isWanted = probe;
    },
  };
}
