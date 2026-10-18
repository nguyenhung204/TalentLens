import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createNoiseGatedStream = vi.fn();
vi.mock('@/lib/audio-noise-gate', () => ({
  createNoiseGatedStream: (...args: unknown[]) => createNoiseGatedStream(...args),
}));

import { useAudioRecorder } from '@/hooks/use-audio-recorder';

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => { deviceId: string };
}

function makeStream(): MediaStream & { track: FakeTrack } {
  const track: FakeTrack = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'mic-1' }),
  };
  return {
    track,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream & { track: FakeTrack };
}

function makeGate() {
  return {
    processedStream: {} as MediaStream,
    audioContext: {} as AudioContext,
    outputNode: {} as AudioNode,
    getLevel: () => 0,
    getInputRms: () => 0,
    getClipping: () => false,
    dispose: vi.fn(),
  };
}

const recorders: FakeMediaRecorder[] = [];
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  static failNext = false;
  constructor() {
    if (FakeMediaRecorder.failNext) {
      FakeMediaRecorder.failNext = false;
      throw new DOMException('codec unavailable', 'NotSupportedError');
    }
    recorders.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
  }
}

let getUserMedia: ReturnType<typeof vi.fn>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useAudioRecorder capture lifecycle', () => {
  beforeEach(() => {
    recorders.length = 0;
    FakeMediaRecorder.failNext = false;
    getUserMedia = vi.fn();
    createNoiseGatedStream.mockReset();
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia,
        enumerateDevices: vi.fn(async () => []),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the microphone once when startRecording is called twice (C3)', async () => {
    const stream = makeStream();
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValue(pending.promise);
    createNoiseGatedStream.mockResolvedValue(makeGate());

    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn() }));

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.startRecording();
      second = result.current.startRecording();
    });
    await act(async () => {
      pending.resolve(stream);
      await Promise.all([first, second]);
    });
    // A call after capture is established is also a no-op.
    await act(async () => {
      await result.current.startRecording();
    });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(recorders).toHaveLength(1);
    expect(result.current.isRecording).toBe(true);
    expect(stream.track.stop).not.toHaveBeenCalled();
  });

  it('releases the mic when unmounted while the permission prompt is pending (H9)', async () => {
    const stream = makeStream();
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValue(pending.promise);
    const gate = makeGate();
    createNoiseGatedStream.mockResolvedValue(gate);

    const { result, unmount } = renderHook(() =>
      useAudioRecorder({ onChunk: vi.fn() }),
    );
    let started!: Promise<void>;
    act(() => {
      started = result.current.startRecording();
    });
    unmount();
    await act(async () => {
      pending.resolve(stream);
      await started;
    });

    expect(stream.track.stop).toHaveBeenCalled();
    expect(createNoiseGatedStream).not.toHaveBeenCalled();
    expect(recorders).toHaveLength(0);
  });

  it('releases the mic and gate when unmounted while the noise gate is building', async () => {
    const stream = makeStream();
    getUserMedia.mockResolvedValue(stream);
    const gate = makeGate();
    const gatePending = deferred<ReturnType<typeof makeGate>>();
    createNoiseGatedStream.mockReturnValue(gatePending.promise);

    const { result, unmount } = renderHook(() =>
      useAudioRecorder({ onChunk: vi.fn() }),
    );
    let started!: Promise<void>;
    act(() => {
      started = result.current.startRecording();
    });
    await act(async () => {
      await Promise.resolve();
    });
    unmount();
    await act(async () => {
      gatePending.resolve(gate);
      await started;
    });

    expect(gate.dispose).toHaveBeenCalled();
    expect(stream.track.stop).toHaveBeenCalled();
    expect(recorders).toHaveLength(0);
  });

  it('stops the raw stream when the noise gate cannot be created', async () => {
    const stream = makeStream();
    getUserMedia.mockResolvedValue(stream);
    createNoiseGatedStream.mockRejectedValue(new Error('AudioContext unavailable'));

    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn() }));
    await act(async () => {
      await result.current.startRecording();
    });

    expect(stream.track.stop).toHaveBeenCalled();
    expect(result.current.isRecording).toBe(false);
    expect(result.current.permissionDenied).toBe(true);
  });

  it('releases a half-open capture so the next start retries (review #11)', async () => {
    const firstStream = makeStream();
    const firstGate = makeGate();
    getUserMedia
      .mockResolvedValueOnce(firstStream)
      .mockImplementation(async () => makeStream());
    createNoiseGatedStream
      .mockResolvedValueOnce(firstGate)
      .mockImplementation(async () => makeGate());
    // The gate/stream refs are set before the recorder fails to construct.
    FakeMediaRecorder.failNext = true;

    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn() }));
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.permissionDenied).toBe(true);
    expect(firstGate.dispose).toHaveBeenCalled();
    expect(firstStream.track.stop).toHaveBeenCalled();

    await act(async () => {
      await result.current.startRecording();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(recorders).toHaveLength(1);
    expect(result.current.isRecording).toBe(true);
  });

  it('can start again after stopRecording', async () => {
    getUserMedia.mockImplementation(async () => makeStream());
    createNoiseGatedStream.mockImplementation(async () => makeGate());

    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn() }));
    await act(async () => {
      await result.current.startRecording();
    });
    act(() => result.current.stopRecording());
    await act(async () => {
      await result.current.startRecording();
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(result.current.isRecording).toBe(true);
  });
});
