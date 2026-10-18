import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_CONTEXT_STUCK_AFTER_MS,
  createAudioContextKeeper,
  type AudioKeeperStatus,
} from '@/lib/audio/audio-context-keeper';
import {
  isTtsBlocked,
  reportTtsBlocked,
  resetTtsAudioStatusForTests,
  resumeBlockedTts,
} from '@/lib/audio/tts-audio-status';

class FakeContext {
  state: string = 'suspended';
  listeners = new Set<() => void>();
  resumeBehavior: 'run' | 'hang' | 'reject' = 'run';
  resume = vi.fn(async () => {
    if (this.resumeBehavior === 'reject') throw new Error('NotAllowedError');
    if (this.resumeBehavior === 'run') this.setState('running');
  });
  addEventListener(_: 'statechange', l: () => void) {
    this.listeners.add(l);
  }
  removeEventListener(_: 'statechange', l: () => void) {
    this.listeners.delete(l);
  }
  setState(state: string) {
    this.state = state;
    this.listeners.forEach((l) => l());
  }
}

function setup(wanted = true) {
  const statuses: AudioKeeperStatus[] = [];
  const log = vi.fn();
  const keeper = createAudioContextKeeper({
    isWanted: () => wanted,
    onStatusChange: (s) => statuses.push(s),
    log,
  });
  const ctx = new FakeContext();
  keeper.attach(ctx);
  return { keeper, ctx, statuses, log };
}

describe('AudioContextKeeper (Safari/iOS state machine)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resumes a suspended context when playback is wanted', async () => {
    const { keeper, ctx } = setup();
    keeper.ensureRunning();
    await vi.runOnlyPendingTimersAsync();
    expect(ctx.resume).toHaveBeenCalled();
    expect(keeper.getStatus()).toBe('running');
  });

  it('auto-resumes after an iOS "interrupted" statechange', async () => {
    const { keeper, ctx } = setup();
    ctx.setState('running');
    expect(keeper.getStatus()).toBe('running');
    ctx.setState('interrupted');
    await Promise.resolve();
    expect(ctx.resume).toHaveBeenCalled();
    expect(keeper.getStatus()).toBe('running');
  });

  it('becomes blocked when resume hangs, and a tap recovers it', async () => {
    const { keeper, ctx, log } = setup();
    ctx.resumeBehavior = 'hang';
    keeper.ensureRunning();
    expect(keeper.getStatus()).toBe('resuming');
    await vi.advanceTimersByTimeAsync(AUDIO_CONTEXT_STUCK_AFTER_MS);
    expect(keeper.getStatus()).toBe('blocked');
    expect(log).toHaveBeenCalled();
    ctx.resumeBehavior = 'run';
    await expect(keeper.requestResume()).resolves.toBe(true);
    expect(keeper.getStatus()).toBe('running');
  });

  it('logs and blocks when resume() rejects (never swallowed)', async () => {
    const { keeper, ctx, log } = setup();
    ctx.resumeBehavior = 'reject';
    keeper.ensureRunning();
    await Promise.resolve();
    await Promise.resolve();
    expect(keeper.getStatus()).toBe('blocked');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('rejected'), expect.any(Error));
  });

  it('ignores suspension while playback is not wanted', async () => {
    const { keeper, ctx } = setup(false);
    ctx.setState('running');
    ctx.setState('suspended');
    await vi.advanceTimersByTimeAsync(AUDIO_CONTEXT_STUCK_AFTER_MS * 2);
    expect(ctx.resume).not.toHaveBeenCalled();
    expect(keeper.getStatus()).not.toBe('blocked');
  });
});

describe('shared TTS blocked status', () => {
  afterEach(() => resetTtsAudioStatusForTests());

  it('clears a source when its tap-resumer succeeds', async () => {
    reportTtsBlocked('web-audio', async () => true);
    reportTtsBlocked('html-audio', async () => false);
    expect(isTtsBlocked()).toBe(true);
    await expect(resumeBlockedTts()).resolves.toBe(false);
    expect(isTtsBlocked()).toBe(true); // html-audio still blocked
  });
});
