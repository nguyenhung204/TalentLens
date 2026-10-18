import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/interviews/api', () => ({
  finalizeInterviewMedia: vi.fn(),
  reserveInterviewMediaChunk: vi.fn(),
  uploadInterviewMediaChunk: vi.fn(),
  verifyInterviewMediaChunk: vi.fn(),
}));
vi.mock('@/lib/interview/media-spill-store', () => ({
  createIndexedDbSpillStore: () => null,
}));

import {
  pickRecorderMimeType,
  startStreamRecorder,
} from '@/hooks/use-interview-media';

const FIREFOX_SUPPORTED = new Set([
  'video/webm;codecs=vp8',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]);
const CHROME_SUPPORTED = new Set([
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]);

interface FakeRecorderOptions {
  failStartFor?: Set<string>;
}

function installMediaRecorder(
  supported: Set<string>,
  { failStartFor = new Set() }: FakeRecorderOptions = {},
) {
  const created: string[] = [];
  class FakeRecorder {
    static isTypeSupported = (mime: string) => supported.has(mime);
    state = 'inactive';
    ondataavailable: ((event: BlobEvent) => void) | null = null;
    readonly mimeType: string;
    constructor(_stream: MediaStream, options: { mimeType: string }) {
      this.mimeType = options.mimeType;
      created.push(options.mimeType);
    }
    start() {
      if (failStartFor.has(this.mimeType)) {
        throw new DOMException(
          `An audio track cannot be recorded: ${this.mimeType}`,
          'NotSupportedError',
        );
      }
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  return created;
}

function stream(audioTracks: number): MediaStream {
  return {
    getAudioTracks: () => Array.from({ length: audioTracks }, () => ({})),
    getTracks: () => [],
  } as unknown as MediaStream;
}

describe('recorder mime selection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Firefox: camera stream with audio uses vp8,opus', () => {
    installMediaRecorder(FIREFOX_SUPPORTED);
    expect(pickRecorderMimeType(true)).toBe('video/webm;codecs=vp8,opus');
  });

  it('Firefox: video-only screen stream keeps vp8', () => {
    installMediaRecorder(FIREFOX_SUPPORTED);
    expect(pickRecorderMimeType(false)).toBe('video/webm;codecs=vp8');
  });

  it('Chrome: camera uses vp9,opus and screen uses vp9', () => {
    installMediaRecorder(CHROME_SUPPORTED);
    expect(pickRecorderMimeType(true)).toBe('video/webm;codecs=vp9,opus');
    expect(pickRecorderMimeType(false)).toBe('video/webm;codecs=vp9');
  });

  it('startStreamRecorder picks the mime from the stream audio tracks', () => {
    const created = installMediaRecorder(FIREFOX_SUPPORTED);
    startStreamRecorder(stream(1), { videoBitsPerSecond: 1 }, vi.fn(), 10);
    startStreamRecorder(stream(0), { videoBitsPerSecond: 1 }, vi.fn(), 10);
    expect(created).toEqual([
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp8',
    ]);
  });

  it('falls back to plain video/webm when start throws NotSupportedError', () => {
    const created = installMediaRecorder(CHROME_SUPPORTED, {
      failStartFor: new Set(['video/webm;codecs=vp9,opus']),
    });
    const recorder = startStreamRecorder(
      stream(1),
      { videoBitsPerSecond: 1 },
      vi.fn(),
      10,
    );
    expect(created).toEqual(['video/webm;codecs=vp9,opus', 'video/webm']);
    expect(recorder.state).toBe('recording');
  });

  it('rethrows when plain video/webm is also rejected', () => {
    installMediaRecorder(CHROME_SUPPORTED, {
      failStartFor: new Set(['video/webm;codecs=vp9,opus', 'video/webm']),
    });
    expect(() =>
      startStreamRecorder(stream(1), { videoBitsPerSecond: 1 }, vi.fn(), 10),
    ).toThrow(/audio track/);
  });
});
