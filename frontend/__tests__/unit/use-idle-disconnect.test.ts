import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE_DISCONNECT_MS, useIdleDisconnect } from '@/hooks/interview-room/use-idle-disconnect';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

const MIN = 60_000;

describe('useIdleDisconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useInterviewSessionStore.getState().reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is 3 minutes by product rule', () => {
    expect(IDLE_DISCONNECT_MS).toBe(3 * MIN);
  });

  it('fires once after 3 minutes without any input', () => {
    const onIdle = vi.fn();
    renderHook(() => useIdleDisconnect({ enabled: true, onIdle }));
    act(() => {
      vi.advanceTimersByTime(3 * MIN - 10_000);
    });
    expect(onIdle).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(onIdle).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(10 * MIN);
    });
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('restarts the clock on keyboard / pointer input', () => {
    const onIdle = vi.fn();
    renderHook(() => useIdleDisconnect({ enabled: true, onIdle }));
    act(() => {
      vi.advanceTimersByTime(2 * MIN);
      window.dispatchEvent(new Event('keydown'));
      vi.advanceTimersByTime(2 * MIN);
    });
    expect(onIdle).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(MIN + 10_000);
    });
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('counts the candidate speaking (partial transcript) as input', () => {
    const onIdle = vi.fn();
    renderHook(() => useIdleDisconnect({ enabled: true, onIdle }));
    act(() => {
      vi.advanceTimersByTime(2 * MIN + 30_000);
      useInterviewSessionStore.getState().setPartialTranscript('xin chào');
      vi.advanceTimersByTime(2 * MIN);
    });
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('tells the server a person is there on mouse/keyboard, at most every 15s, never for speech', () => {
    const onInput = vi.fn();
    renderHook(() =>
      useIdleDisconnect({ enabled: true, onIdle: vi.fn(), onInput }),
    );
    act(() => {
      window.dispatchEvent(new Event('keydown'));
      window.dispatchEvent(new Event('keydown'));
      vi.advanceTimersByTime(5_000);
      window.dispatchEvent(new Event('pointerdown'));
    });
    expect(onInput).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(15_000);
      window.dispatchEvent(new Event('keydown'));
    });
    expect(onInput).toHaveBeenCalledTimes(2);
    // Speech reaches the server by itself; it is not echoed as a heartbeat.
    act(() => {
      useInterviewSessionStore.getState().setPartialTranscript('xin chào');
      vi.advanceTimersByTime(60_000);
    });
    expect(onInput).toHaveBeenCalledTimes(2);
  });

  it('AI activity does not count as input: a silent candidate is disconnected even while the AI keeps talking', () => {
    const onIdle = vi.fn();
    renderHook(() => useIdleDisconnect({ enabled: true, onIdle }));
    // The workflow encourages every ~20s and moves to the next question.
    const store = useInterviewSessionStore.getState();
    for (let t = 0; t < 3 * MIN; t += 20_000) {
      act(() => {
        useInterviewSessionStore.setState({ currentQuestionIndex: t / 20_000 + 1 });
        store.setTTSPlaying(true);
        vi.advanceTimersByTime(20_000);
      });
    }
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('does nothing while disabled (paused / not started)', () => {
    const onIdle = vi.fn();
    renderHook(() => useIdleDisconnect({ enabled: false, onIdle }));
    act(() => {
      vi.advanceTimersByTime(10 * MIN);
    });
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('re-arms with a fresh window after being enabled again', () => {
    const onIdle = vi.fn();
    const { rerender } = renderHook(
      ({ enabled }) => useIdleDisconnect({ enabled, onIdle }),
      { initialProps: { enabled: true } },
    );
    act(() => {
      vi.advanceTimersByTime(3 * MIN + 10_000);
    });
    expect(onIdle).toHaveBeenCalledTimes(1);
    rerender({ enabled: false });
    rerender({ enabled: true });
    act(() => {
      vi.advanceTimersByTime(2 * MIN);
    });
    expect(onIdle).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(MIN + 10_000);
    });
    expect(onIdle).toHaveBeenCalledTimes(2);
  });
});
