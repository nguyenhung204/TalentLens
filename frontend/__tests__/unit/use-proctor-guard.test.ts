import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  interruptInterview: vi.fn(async () => ({ forfeited: false, attempts_remaining: 2 })),
}));
vi.mock('@/features/interviews/api', () => api);

import { useProctorGuard } from '@/hooks/use-proctor-guard';
import type { ProctorEventSink } from '@/lib/proctoring/types';

function fakeSink() {
  let n = 0;
  const log: string[] = [];
  const sink: ProctorEventSink = {
    begin: vi.fn((type) => {
      log.push(`begin:${type}`);
      return `e${++n}`;
    }),
    end: vi.fn((id) => {
      log.push(`end:${id}`);
    }),
    instant: vi.fn((type, o) => {
      log.push(`instant:${type}${o?.meta?.action ? `:${o.meta.action}` : ''}`);
      return `i${++n}`;
    }),
    attachEvidence: vi.fn(),
  };
  return { sink, log };
}

let hidden = false;
function setHidden(value: boolean) {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

function renderGuard(opts: { isIOS: boolean; fullscreenSupported?: boolean; sink: ProctorEventSink; cameraStream?: MediaStream | null }) {
  const onInterrupt = vi.fn();
  const onStopMedia = vi.fn();
  const onMicSignal = vi.fn();
  const view = renderHook(() =>
    useProctorGuard({
      sessionId: 's-1',
      questionIndex: 1,
      enabled: true,
      screenStream: null,
      cameraStream: opts.cameraStream ?? null,
      onInterrupt,
      onStopMedia,
      reporter: opts.sink,
      onMicSignal,
      isIOS: opts.isIOS,
      fullscreenSupported: opts.fullscreenSupported ?? true,
    }),
  );
  return { ...view, onInterrupt, onStopMedia, onMicSignal };
}

describe('useProctorGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('desktop: tab_hidden interrupts and is logged as an episode', async () => {
    const { sink, log } = fakeSink();
    const { onStopMedia } = renderGuard({ isIOS: false, sink });
    act(() => setHidden(true));
    expect(onStopMedia).toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(api.interruptInterview).toHaveBeenCalledWith(
      expect.objectContaining({ reasons: ['tab_hidden'] }),
    );
    expect(log).toContain('begin:tab_hidden');
  });

  it('iOS: tab hidden < 30 s is only an event, no interrupt/attempt', async () => {
    const { sink, log } = fakeSink();
    const { onStopMedia } = renderGuard({ isIOS: true, sink });
    act(() => setHidden(true));
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => setHidden(false));
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(onStopMedia).not.toHaveBeenCalled();
    expect(api.interruptInterview).not.toHaveBeenCalled();
    expect(log).toEqual(['begin:tab_hidden', 'end:e1']);
  });

  it('iOS: hidden ≥ 30 s (timer frozen in background) interrupts on return', async () => {
    const { sink } = fakeSink();
    renderGuard({ isIOS: true, sink });
    const realNow = Date.now();
    act(() => setHidden(true));
    // Simulate a frozen background tab: wall clock moves, timers do not fire.
    vi.setSystemTime(realNow + 45_000);
    act(() => setHidden(false));
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(api.interruptInterview).toHaveBeenCalledWith(
      expect.objectContaining({ reasons: ['tab_hidden'] }),
    );
  });

  it('window blur shorter than 2 s is ignored; ≥ 2 s becomes a window_blur episode', () => {
    const { sink, log } = fakeSink();
    const { onStopMedia } = renderGuard({ isIOS: false, sink });
    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(1_500);
      window.dispatchEvent(new Event('focus'));
    });
    expect(log).toEqual([]);
    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(2_100);
    });
    expect(log).toEqual(['begin:window_blur']);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(log).toEqual(['begin:window_blur', 'end:e1']);
    expect(onStopMedia).not.toHaveBeenCalled();
  });

  it('copy/paste/cut are logged (throttled), never interrupt', () => {
    const { sink, log } = fakeSink();
    renderGuard({ isIOS: false, sink });
    act(() => {
      document.dispatchEvent(new Event('copy'));
      document.dispatchEvent(new Event('paste')); // within 1 s: throttled
      vi.advanceTimersByTime(1_100);
      document.dispatchEvent(new Event('paste'));
    });
    expect(log).toEqual(['instant:copy_paste:copy', 'instant:copy_paste:paste']);
    expect(api.interruptInterview).not.toHaveBeenCalled();
  });

  it('webkitfullscreenchange exit is handled after the grace period', async () => {
    const { sink, log } = fakeSink();
    renderGuard({ isIOS: false, sink });
    act(() => {
      vi.advanceTimersByTime(9_000);
      document.dispatchEvent(new Event('webkitfullscreenchange'));
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(log).toContain('instant:fullscreen_exit');
    expect(api.interruptInterview).toHaveBeenCalledWith(
      expect.objectContaining({ reasons: ['fullscreen_exit'] }),
    );
  });

  it('R-40 several reasons within 500 ms become a single interrupt', async () => {
    const { sink } = fakeSink();
    renderGuard({ isIOS: false, sink });
    act(() => {
      vi.advanceTimersByTime(9_000);
      setHidden(true);
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(api.interruptInterview).toHaveBeenCalledTimes(1);
    const { reasons } = (api.interruptInterview.mock.calls[0] as unknown as [{ reasons: string[] }])[0];
    expect(reasons).toEqual(expect.arrayContaining(['tab_hidden', 'fullscreen_exit']));
  });

  it('no fullscreen support (iPhone): fullscreen changes are not proctored', async () => {
    const { sink, log } = fakeSink();
    renderGuard({ isIOS: true, fullscreenSupported: false, sink });
    act(() => {
      vi.advanceTimersByTime(9_000);
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(log).toEqual([]);
    expect(api.interruptInterview).not.toHaveBeenCalled();
  });

  it('mic track mute/unmute/ended are forwarded as mic signals', () => {
    const { sink } = fakeSink();
    const micTrack = new EventTarget();
    const cameraStream = {
      getVideoTracks: () => [],
      getAudioTracks: () => [micTrack],
    } as unknown as MediaStream;
    const { onMicSignal } = renderGuard({ isIOS: false, sink, cameraStream });
    act(() => {
      micTrack.dispatchEvent(new Event('mute'));
      micTrack.dispatchEvent(new Event('unmute'));
      micTrack.dispatchEvent(new Event('ended'));
    });
    expect(onMicSignal.mock.calls.map(([r]) => `${r.signal}:${r.phase}`)).toEqual([
      'mic_muted:start',
      'mic_muted:end',
      'mic_ended:start',
    ]);
  });
});
