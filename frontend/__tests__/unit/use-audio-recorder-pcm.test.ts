import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createNoiseGatedStream = vi.fn();
vi.mock('@/lib/audio-noise-gate', () => ({
  createNoiseGatedStream: (...args: unknown[]) => createNoiseGatedStream(...args),
}));

const ensurePcmWorklet = vi.fn();
const startPcmCapture = vi.fn();
vi.mock('@/lib/audio/pcm-capture', () => ({
  ensurePcmWorklet: (...args: unknown[]) => ensurePcmWorklet(...args),
  startPcmCapture: (...args: unknown[]) => startPcmCapture(...args),
}));

const uplink = vi.hoisted(() => ({ active: 'pcm_s16le_16k' as string | undefined, set: [] as unknown[] }));
vi.mock('@/lib/audio/uplink-format', () => ({
  getActiveUplinkFormat: () => uplink.active,
  setActiveUplinkFormat: (format: string | undefined) => {
    uplink.set.push(format);
    uplink.active = format;
  },
}));

import { useAudioRecorder } from '@/hooks/use-audio-recorder';
import { subscribeMicHealth, type MicHealthEvent } from '@/lib/audio/mic-health-events';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

class FakeTrack extends EventTarget {
  stop = vi.fn();
  readyState: 'live' | 'ended' = 'live';
  getSettings = () => ({ deviceId: 'mic-1' });
}

function makeStream() {
  const track = new FakeTrack();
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

const recorders: unknown[] = [];
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  ondataavailable: unknown = null;
  constructor() {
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

describe('useAudioRecorder PCM uplink', () => {
  beforeEach(() => {
    recorders.length = 0;
    uplink.active = 'pcm_s16le_16k';
    uplink.set = [];
    getUserMedia = vi.fn(async () => makeStream());
    createNoiseGatedStream.mockReset().mockImplementation(async () => makeGate());
    ensurePcmWorklet.mockReset().mockResolvedValue(undefined);
    startPcmCapture.mockReset();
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
    useInterviewSessionStore.setState({ flowState: 'READY', isTTSPlaying: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('streams worklet frames as chunks instead of starting a MediaRecorder', async () => {
    let onFrame!: (frame: ArrayBuffer) => void;
    const capture = { stop: vi.fn(), reset: vi.fn() };
    startPcmCapture.mockImplementation((_ctx, _node, cb) => {
      onFrame = cb;
      return capture;
    });
    const onChunk = vi.fn();
    const { result } = renderHook(() => useAudioRecorder({ onChunk }));
    await act(async () => {
      await result.current.startRecording();
    });

    expect(ensurePcmWorklet).toHaveBeenCalledTimes(1);
    expect(recorders).toHaveLength(0);
    expect(uplink.set).toEqual(['pcm_s16le_16k']);

    onFrame(new ArrayBuffer(5_120));
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect((onChunk.mock.calls[0][0] as Blob).size).toBe(5_120);

    // Paused for TTS: no chunk, worklet node released; resume builds a new one.
    act(() => result.current.pauseSending());
    expect(capture.stop).toHaveBeenCalled();
    act(() => result.current.resumeSending());
    expect(startPcmCapture).toHaveBeenCalledTimes(2);
  });

  it('falls back to MediaRecorder WebM when the worklet cannot load', async () => {
    ensurePcmWorklet.mockRejectedValue(new Error('CSP blocked'));
    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn() }));
    await act(async () => {
      await result.current.startRecording();
    });
    expect(startPcmCapture).not.toHaveBeenCalled();
    expect(recorders).toHaveLength(1);
    expect(uplink.set).toEqual(['webm_opus']);
  });

  it('re-acquires the mic after the track ends and reports mic_ended / mic_recovered', async () => {
    startPcmCapture.mockImplementation(() => ({ stop: vi.fn(), reset: vi.fn() }));
    const first = makeStream();
    getUserMedia.mockResolvedValueOnce(first).mockImplementation(async () => makeStream());
    const events: MicHealthEvent[] = [];
    const unsubscribe = subscribeMicHealth((e) => events.push(e));
    const onMicHealth = vi.fn();
    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn(), onMicHealth }));
    await act(async () => {
      await result.current.startRecording();
    });

    await act(async () => {
      first.track.readyState = 'ended';
      first.track.dispatchEvent(new Event('ended'));
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(events.map((e) => e.type)).toEqual(['mic_ended', 'mic_recovered']);
    expect(onMicHealth).toHaveBeenCalledTimes(2);
    expect(result.current.isRecording).toBe(true);
    unsubscribe();
  });

  it('reports mic_muted start/end from the track', async () => {
    startPcmCapture.mockImplementation(() => ({ stop: vi.fn(), reset: vi.fn() }));
    const stream = makeStream();
    getUserMedia.mockResolvedValueOnce(stream);
    const onMicHealth = vi.fn();
    const { result } = renderHook(() => useAudioRecorder({ onChunk: vi.fn(), onMicHealth }));
    await act(async () => {
      await result.current.startRecording();
    });
    stream.track.dispatchEvent(new Event('mute'));
    stream.track.dispatchEvent(new Event('unmute'));
    const phases = onMicHealth.mock.calls.map(([e]) => `${e.type}:${e.phase}`);
    expect(phases).toEqual(['mic_muted:start', 'mic_muted:end']);
  });
});
