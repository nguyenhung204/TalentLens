import { act, renderHook } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TTS_PREBUFFER_BASE_SEC,
  TTS_PREBUFFER_MAX_SEC,
  adaptPrebufferTarget,
} from '@/lib/tts-gapless-schedule';
import { useWebAudioTts } from '@/hooks/tts/use-web-audio-tts';
import type { PcmAudioChunk } from '@/lib/audio/tts-chunk';

describe('adaptPrebufferTarget', () => {
  it('grows after an underrun, capped at the max', () => {
    let target = TTS_PREBUFFER_BASE_SEC;
    target = adaptPrebufferTarget(target, 'underrun');
    expect(target).toBeGreaterThan(TTS_PREBUFFER_BASE_SEC);
    for (let i = 0; i < 20; i++) target = adaptPrebufferTarget(target, 'underrun');
    expect(target).toBe(TTS_PREBUFFER_MAX_SEC);
  });

  it('decays slowly on clean streams, never below the base', () => {
    let target = TTS_PREBUFFER_MAX_SEC;
    const once = adaptPrebufferTarget(target, 'clean_stream');
    expect(once).toBeLessThan(TTS_PREBUFFER_MAX_SEC);
    // Decay is gentler than growth.
    expect(TTS_PREBUFFER_MAX_SEC - once).toBeLessThan(
      adaptPrebufferTarget(TTS_PREBUFFER_BASE_SEC, 'underrun') - TTS_PREBUFFER_BASE_SEC,
    );
    for (let i = 0; i < 50; i++) target = adaptPrebufferTarget(target, 'clean_stream');
    expect(target).toBe(TTS_PREBUFFER_BASE_SEC);
  });

  it('recovers from a non-finite input', () => {
    expect(adaptPrebufferTarget(Number.NaN, 'clean_stream')).toBe(TTS_PREBUFFER_BASE_SEC);
  });
});

/* ------------------------------------------------------------------ */
/* Hook-level: re-prime after underrun                                 */
/* ------------------------------------------------------------------ */

const SAMPLE_RATE = 1000;

class FakeSource {
  buffer: { duration: number } | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  connect() {}
  start(at: number) {
    this.startedAt = at;
    fakeContext.sources.push(this);
  }
  stop() {}
}

class FakeContext {
  currentTime = 0;
  state = 'running';
  destination = {};
  sources: FakeSource[] = [];
  createGain() {
    return { gain: { value: 1 }, connect() {} };
  }
  createBuffer(_channels: number, length: number, rate: number) {
    return { duration: length / rate, copyToChannel() {} };
  }
  createBufferSource() {
    return new FakeSource();
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

let fakeContext: FakeContext;

function packet(seconds: number): PcmAudioChunk {
  return {
    pcm: new Float32Array(Math.round(seconds * SAMPLE_RATE)),
    sampleRate: SAMPLE_RATE,
  } as PcmAudioChunk;
}

function renderTts() {
  const onPlayingChange = vi.fn();
  const hook = renderHook(() => {
    const generationRef = useRef(1);
    const playingRef = useRef(false);
    const explicitStreamLifecycleRef = useRef(true);
    const streamOpenRef = useRef(true);
    const api = useWebAudioTts({
      generationRef,
      playingRef,
      explicitStreamLifecycleRef,
      streamOpenRef,
      onFirstAudible: () => undefined,
      onPlayingChange,
    });
    return { api, streamOpenRef, explicitStreamLifecycleRef };
  });
  return { ...hook, onPlayingChange };
}

describe('useWebAudioTts adaptive jitter buffer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fakeContext = new FakeContext();
    (window as unknown as { AudioContext: unknown }).AudioContext = class {
      constructor() {
        return fakeContext;
      }
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
  });

  it('holds the first packets until the base prebuffer is reached', () => {
    const { result } = renderTts();
    act(() => {
      result.current.api.enqueue(packet(0.2), 1);
      result.current.api.enqueue(packet(0.2), 1);
    });
    expect(fakeContext.sources).toHaveLength(0);
    act(() => {
      result.current.api.enqueue(packet(0.3), 1);
    });
    expect(fakeContext.sources).toHaveLength(3);
  });

  it('re-primes with a larger buffer after an underrun instead of trickling packets', () => {
    const { result, onPlayingChange } = renderTts();
    act(() => {
      result.current.api.enqueue(packet(0.7), 1);
    });
    expect(fakeContext.sources).toHaveLength(1);
    expect(onPlayingChange).toHaveBeenCalledTimes(1);

    // Playback drains (0.7s scheduled) and the network stalls past it.
    fakeContext.currentTime = 2;
    act(() => {
      result.current.api.enqueue(packet(0.3), 1);
    });
    // Re-priming: the late packet is held, not played alone.
    expect(fakeContext.sources).toHaveLength(1);

    // Base (0.6s) is no longer enough after an underrun; 0.6s buffered waits.
    act(() => {
      result.current.api.enqueue(packet(0.3), 1);
    });
    expect(fakeContext.sources).toHaveLength(1);

    // Crossing the grown target (0.9s) releases everything gaplessly.
    act(() => {
      result.current.api.enqueue(packet(0.35), 1);
    });
    expect(fakeContext.sources).toHaveLength(4);
    const [, a, b, c] = fakeContext.sources;
    expect(b!.startedAt).toBeCloseTo(a!.startedAt! + 0.3);
    expect(c!.startedAt).toBeCloseTo(b!.startedAt! + 0.3);
    // No per-packet playing churn.
    expect(onPlayingChange).toHaveBeenCalledTimes(1);
  });

  it('never stalls a sparse stream: the prime deadline flushes what it has', () => {
    const { result } = renderTts();
    act(() => {
      result.current.api.enqueue(packet(0.1), 1);
    });
    expect(fakeContext.sources).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(fakeContext.sources).toHaveLength(1);
  });

  it('does not arm a new prime timer for every packet once primed', () => {
    const { result } = renderTts();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    act(() => {
      result.current.api.enqueue(packet(0.7), 1);
    });
    const afterPrime = setTimeoutSpy.mock.calls.length;
    act(() => {
      for (let i = 0; i < 10; i++) result.current.api.enqueue(packet(0.1), 1);
    });
    expect(setTimeoutSpy.mock.calls.length).toBe(afterPrime);
    setTimeoutSpy.mockRestore();
  });
});
