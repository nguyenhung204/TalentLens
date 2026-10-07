import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffDelay, scheduleWhenVisible } from '@/lib/visibility-poll';

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('backoffDelay', () => {
  it('grows exponentially and caps', () => {
    const opts = { initialMs: 1000, maxMs: 5000, factor: 2 };
    expect(backoffDelay(0, opts)).toBe(1000);
    expect(backoffDelay(1, opts)).toBe(2000);
    expect(backoffDelay(2, opts)).toBe(4000);
    expect(backoffDelay(10, opts)).toBe(5000);
  });
});

describe('scheduleWhenVisible', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    setHidden(false);
  });

  it('fires normally when visible', () => {
    const cb = vi.fn();
    scheduleWhenVisible(cb, 100);
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('waits for the tab to become visible again', () => {
    const cb = vi.fn();
    setHidden(true);
    scheduleWhenVisible(cb, 100);
    vi.advanceTimersByTime(10_000);
    expect(cb).not.toHaveBeenCalled();
    setHidden(false);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled while waiting', () => {
    const cb = vi.fn();
    setHidden(true);
    const cancel = scheduleWhenVisible(cb, 100);
    vi.advanceTimersByTime(200);
    cancel();
    setHidden(false);
    expect(cb).not.toHaveBeenCalled();
  });
});
