import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));

import {
  READY_FALLBACK_MS,
  useGreetingReady,
} from '@/hooks/interview-room/use-greeting-ready';

type Props = { isTTSPlaying: boolean; greetingQuestionId?: string };

function setup(initial: Props) {
  return renderHook(
    ({ isTTSPlaying, greetingQuestionId }: Props) =>
      useGreetingReady({
        isGreeting: true,
        greetingQuestionId: greetingQuestionId ?? 'g-1',
        isTTSPlaying,
        sendReady: vi.fn(async () => undefined),
        stopPlayback: vi.fn(),
        t: ((key: string) => key) as never,
      }),
    { initialProps: initial },
  );
}

describe('useGreetingReady', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays disabled before greeting audio starts (idle TTS is not "finished")', () => {
    const { result } = setup({ isTTSPlaying: false });
    expect(result.current.readyEnabled).toBe(false);
  });

  it('enables only after greeting TTS started and then stopped', () => {
    const { result, rerender } = setup({ isTTSPlaying: false });
    rerender({ isTTSPlaying: true });
    expect(result.current.readyEnabled).toBe(false);

    // The fallback must not unlock while the greeting is audibly playing.
    act(() => {
      vi.advanceTimersByTime(READY_FALLBACK_MS * 2);
    });
    expect(result.current.readyEnabled).toBe(false);

    rerender({ isTTSPlaying: false });
    expect(result.current.readyEnabled).toBe(true);
  });

  it('enables after the fallback when greeting TTS never starts (audio error)', () => {
    const { result } = setup({ isTTSPlaying: false });
    act(() => {
      vi.advanceTimersByTime(READY_FALLBACK_MS - 1);
    });
    expect(result.current.readyEnabled).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.readyEnabled).toBe(true);
  });
});
