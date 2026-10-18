import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  finalizeInterviewMedia: vi.fn(),
  reserveInterviewMediaChunk: vi.fn(async () => ({ reservation_id: 'r1', upload_url: 'http://minio/put' })),
  uploadInterviewMediaChunk: vi.fn(async () => undefined),
  verifyInterviewMediaChunk: vi.fn(async () => new Response(null)),
}));
vi.mock('@/features/interviews/api', () => api);
vi.mock('@/lib/interview/media-spill-store', () => ({
  createIndexedDbSpillStore: () => null,
}));

import {
  acquireInterviewStreams,
  pickRecorderMimeType,
  startStreamRecorder,
  useInterviewMedia,
} from '@/hooks/use-interview-media';
import { plainContainerOf, resolveChunkContentType } from '@/lib/proctoring/media-recorder';

const SAFARI_17 = new Set([
  'video/mp4',
  'video/mp4;codecs=avc1',
  'video/mp4;codecs=avc1,mp4a',
]);
const CHROME = new Set(['video/webm;codecs=vp9', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']);

const recorders: FakeRecorder[] = [];
class FakeRecorder {
  static supported = new Set<string>();
  static failStartFor = new Set<string>();
  static isTypeSupported = (mime: string) => FakeRecorder.supported.has(mime);
  state = 'inactive';
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  readonly mimeType: string;
  constructor(_s: MediaStream, options: { mimeType?: string }) {
    this.mimeType = options.mimeType ?? '';
    recorders.push(this);
  }
  start() {
    if (FakeRecorder.failStartFor.has(this.mimeType)) {
      throw new DOMException('nope', 'NotSupportedError');
    }
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
  }
}

function track(settings: Record<string, unknown> = {}) {
  return { stop: vi.fn(), getSettings: () => settings, applyConstraints: vi.fn(async () => undefined) };
}

function mediaStream(video: ReturnType<typeof track>, audio = false): MediaStream {
  return {
    getTracks: () => [video],
    getVideoTracks: () => [video],
    getAudioTracks: () => (audio ? [{}] : []),
  } as unknown as MediaStream;
}

let calls: string[];
function installDevices(opts: { display?: boolean; surface?: string } = {}) {
  calls = [];
  const cameraTrack = track();
  const screenTrack = track(opts.surface === undefined ? {} : { displaySurface: opts.surface });
  const devices: Record<string, unknown> = {
    getUserMedia: vi.fn(async () => {
      calls.push('getUserMedia');
      return mediaStream(cameraTrack, true);
    }),
  };
  if (opts.display !== false) {
    devices.getDisplayMedia = vi.fn(() => {
      calls.push('getDisplayMedia');
      return Promise.resolve(mediaStream(screenTrack));
    });
  }
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
  return { cameraTrack, screenTrack, devices };
}

describe('recorder mime picker (Safari / Firefox / Chrome)', () => {
  beforeEach(() => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    FakeRecorder.failStartFor = new Set();
    recorders.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('Safari before 18.4 (mp4 only) picks H.264/AAC, then H.264', () => {
    FakeRecorder.supported = SAFARI_17;
    expect(pickRecorderMimeType(true)).toBe('video/mp4;codecs=avc1,mp4a');
    expect(pickRecorderMimeType(false)).toBe('video/mp4;codecs=avc1');
  });

  it('Chrome keeps webm even though it also reports mp4', () => {
    FakeRecorder.supported = CHROME;
    expect(pickRecorderMimeType(true)).toBe('video/webm;codecs=vp9,opus');
  });

  it('plain video/mp4 when codec strings are not recognised', () => {
    FakeRecorder.supported = new Set(['video/mp4']);
    expect(pickRecorderMimeType(true)).toBe('video/mp4');
  });

  it('nothing supported → browser default (no mimeType option)', () => {
    FakeRecorder.supported = new Set();
    expect(pickRecorderMimeType(true)).toBe('');
    startStreamRecorder(mediaStream(track(), true), { videoBitsPerSecond: 1 }, vi.fn(), 10);
    expect(recorders[0].mimeType).toBe('');
  });

  it('mp4 codec refused at start falls back to plain video/mp4, not webm', () => {
    FakeRecorder.supported = SAFARI_17;
    FakeRecorder.failStartFor = new Set(['video/mp4;codecs=avc1,mp4a']);
    const rec = startStreamRecorder(mediaStream(track(), true), { videoBitsPerSecond: 1 }, vi.fn(), 10);
    expect(rec.mimeType).toBe('video/mp4');
  });

  it('content type helpers', () => {
    expect(plainContainerOf('video/mp4;codecs=avc1')).toBe('video/mp4');
    expect(plainContainerOf('video/webm;codecs=vp8')).toBe('video/webm');
    expect(resolveChunkContentType('video/mp4;codecs=avc1', 'video/webm')).toBe('video/mp4;codecs=avc1');
    expect(resolveChunkContentType('', 'video/mp4')).toBe('video/mp4');
    expect(resolveChunkContentType(undefined, '')).toBe('video/webm');
  });
});

describe('acquireInterviewStreams', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('calls getDisplayMedia synchronously, before getUserMedia (user gesture)', async () => {
    installDevices({ surface: 'monitor' });
    const pending = acquireInterviewStreams(true);
    // Nothing awaited yet: the share prompt was requested inside the click.
    expect(calls).toEqual(['getDisplayMedia', 'getUserMedia']);
    await expect(pending).resolves.toMatchObject({ flags: [] });
  });

  it('no getDisplayMedia + screen required → blocked, camera never opened', async () => {
    const { devices } = installDevices({ display: false });
    await expect(acquireInterviewStreams(true)).rejects.toThrow('SCREEN_CAPTURE_UNSUPPORTED');
    expect(devices.getUserMedia).not.toHaveBeenCalled();
  });

  it('no getDisplayMedia + screen optional → camera only, flagged', async () => {
    installDevices({ display: false });
    const media = await acquireInterviewStreams(false);
    expect(media.screen).toBeNull();
    expect(media.flags).toEqual(['screen_capture_unavailable']);
  });

  it('displaySurface undefined (macOS Safari) → allowed but screen_surface_unverified', async () => {
    installDevices({});
    const media = await acquireInterviewStreams(true);
    expect(media.flags).toEqual(['screen_surface_unverified']);
  });

  it('window share is rejected and both streams released', async () => {
    const { cameraTrack, screenTrack } = installDevices({ surface: 'window' });
    await expect(acquireInterviewStreams(true)).rejects.toThrow('ENTIRE_SCREEN_REQUIRED');
    expect(cameraTrack.stop).toHaveBeenCalled();
    expect(screenTrack.stop).toHaveBeenCalled();
  });
});

describe('useInterviewMedia upload content type', () => {
  beforeEach(() => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    FakeRecorder.supported = SAFARI_17;
    FakeRecorder.failStartFor = new Set();
    recorders.length = 0;
    vi.clearAllMocks();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uploads with the recorder mimeType (mp4), and reports flags on start', async () => {
    installDevices({ display: false });
    const onCaptureFlag = vi.fn();
    const { result } = renderHook(() =>
      useInterviewMedia({ sessionId: 's-1', questionIndex: 1, screenRequired: false, onCaptureFlag }),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(recorders).toHaveLength(1); // no screen recorder without a screen
    expect(onCaptureFlag).toHaveBeenCalledWith('screen_capture_unavailable');
    const cam = recorders[0];
    act(() => {
      cam.ondataavailable?.({
        data: new Blob(['x'], { type: 'video/mp4' }),
        target: cam,
      } as unknown as BlobEvent);
    });
    await waitFor(() => expect(api.reserveInterviewMediaChunk).toHaveBeenCalled());
    expect(api.reserveInterviewMediaChunk).toHaveBeenCalledWith(
      expect.objectContaining({ contentType: 'video/mp4;codecs=avc1,mp4a', mediaType: 'video' }),
    );
    await waitFor(() => expect(api.uploadInterviewMediaChunk).toHaveBeenCalled());
    expect(api.uploadInterviewMediaChunk).toHaveBeenCalledWith(
      'http://minio/put',
      expect.any(Blob),
      'video/mp4;codecs=avc1,mp4a',
    );
  });
});
