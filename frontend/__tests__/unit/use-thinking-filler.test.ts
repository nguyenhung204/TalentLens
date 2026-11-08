import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FILLER_CLIPS,
  FILLER_DELAY_MS,
  FILLER_FADE_MS,
  fillerLanguageFor,
  nextClipIndex,
  useThinkingFiller,
} from '@/hooks/interview-room/use-thinking-filler';

class FakeAudio {
  static played: FakeAudio[] = [];
  src: string;
  volume = 1;
  paused = true;
  preload = '';
  constructor(src = '') {
    this.src = src;
  }
  play() {
    this.paused = false;
    FakeAudio.played.push(this);
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

describe('fillerLanguageFor', () => {
  it('follows the language the interviewer is speaking', () => {
    expect(fillerLanguageFor('Bạn tối ưu truy vấn chậm như thế nào?')).toBe('vi');
    expect(fillerLanguageFor('How do you deploy a service?')).toBe('en');
    expect(fillerLanguageFor(undefined)).toBe('en');
  });
});

describe('nextClipIndex', () => {
  it('never repeats the previous clip', () => {
    for (const r of [0, 0.4, 0.99]) {
      expect(nextClipIndex(1, 3, () => r)).not.toBe(1);
    }
    expect(nextClipIndex(-1, 3, () => 0)).toBe(0);
    expect(nextClipIndex(0, 1)).toBe(0);
  });
});

describe('useThinkingFiller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeAudio.played = [];
    vi.stubGlobal('Audio', FakeAudio);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const render = (processing: boolean, enabled = true) =>
    renderHook((props: { processing: boolean; enabled: boolean }) =>
      useThinkingFiller({
        processing: props.processing,
        interviewerText: 'Bạn deploy ứng dụng như thế nào?',
        enabled: props.enabled,
      }),
    { initialProps: { processing, enabled } });

  it('plays a Vietnamese clip once the reply is late', () => {
    render(true);
    expect(FakeAudio.played).toHaveLength(0);
    vi.advanceTimersByTime(FILLER_DELAY_MS);
    expect(FakeAudio.played).toHaveLength(1);
    expect(FILLER_CLIPS.vi).toContain(FakeAudio.played[0]!.src);
  });

  it('stays silent when the reply arrives before the delay', () => {
    const { rerender } = render(true);
    vi.advanceTimersByTime(FILLER_DELAY_MS - 50);
    rerender({ processing: false, enabled: true });
    vi.advanceTimersByTime(1000);
    expect(FakeAudio.played).toHaveLength(0);
  });

  it('fades out and pauses when the reply starts', () => {
    const { rerender } = render(true);
    vi.advanceTimersByTime(FILLER_DELAY_MS);
    const clip = FakeAudio.played[0]!;
    rerender({ processing: false, enabled: true });
    vi.advanceTimersByTime(FILLER_FADE_MS + 20);
    expect(clip.paused).toBe(true);
    expect(clip.volume).toBe(0);
  });

  it('does nothing when disabled (greeting / room not active)', () => {
    render(true, false);
    vi.advanceTimersByTime(2000);
    expect(FakeAudio.played).toHaveLength(0);
  });
});
