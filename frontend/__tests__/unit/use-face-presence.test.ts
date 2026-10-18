/**
 * useFacePresence wiring: camera frame -> worker DETECT -> RESULT ->
 * FaceEpisodeTracker -> reporter episode (+ snapshot evidence), with a mocked
 * Web Worker so the MediaPipe model never loads.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  recordInterviewSignal: vi.fn(async () => undefined),
  uploadProctorSnapshot: vi.fn(async () => 'proctoring/s-1/snap-1.jpg'),
  captureSnapshotJpeg: vi.fn(async () => new Blob(['jpeg'], { type: 'image/jpeg' })),
  grabDetectionFrame: vi.fn(async () => ({ data: { buffer: new ArrayBuffer(4) } })),
  measureBrightness: vi.fn(() => 120),
}));

vi.mock('@/components/toast-stack', () => ({ showToast: mocks.showToast }));
vi.mock('@/features/interviews/api', () => ({
  recordInterviewSignal: mocks.recordInterviewSignal,
}));
vi.mock('@/lib/proctoring/api', () => ({
  uploadProctorSnapshot: mocks.uploadProctorSnapshot,
}));
vi.mock('@/lib/proctoring/frame-tools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/proctoring/frame-tools')>()),
  captureSnapshotJpeg: mocks.captureSnapshotJpeg,
  grabDetectionFrame: mocks.grabDetectionFrame,
  measureBrightness: mocks.measureBrightness,
}));

import { useFacePresence } from '@/hooks/use-face-presence';
import type { ProctorEventSink } from '@/lib/proctoring/types';

/** What the fake detector "sees" on the next frame. */
const scene = { numFaces: 1, isGazeDeviated: false };

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  detectCount = 0;
  terminated = false;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(msg: { type: string; requestId?: number }): void {
    if (msg.type === 'INIT') {
      queueMicrotask(() => this.emit({ type: 'READY' }));
    } else if (msg.type === 'DETECT') {
      this.detectCount += 1;
      const payload = { requestId: msg.requestId, ...scene };
      queueMicrotask(() => this.emit({ type: 'RESULT', payload }));
    }
  }

  terminate(): void {
    this.terminated = true;
  }

  private emit(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function makeSink() {
  let n = 0;
  const sink = {
    begin: vi.fn((_type: string) => `evt-${++n}`),
    end: vi.fn(),
    instant: vi.fn(() => 'instant'),
    attachEvidence: vi.fn(),
  };
  return sink as typeof sink & ProctorEventSink;
}

const restore: Array<() => void> = [];
function stubGetter(proto: object, key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(proto, key);
  Object.defineProperty(proto, key, { configurable: true, get: () => value });
  restore.push(() => {
    if (original) Object.defineProperty(proto, key, original);
    else delete (proto as Record<string, unknown>)[key];
  });
}

/** Advance `ms` of 250 ms sampling ticks, letting each frame round-trip. */
async function run(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function mount(sink: ProctorEventSink) {
  return renderHook(() =>
    useFacePresence({
      sessionId: 's-1',
      cameraStream: {} as MediaStream,
      enabled: true,
      questionIndex: 2,
      reporter: sink,
    }),
  );
}

describe('useFacePresence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-18T09:00:00Z'));
    FakeWorker.instances = [];
    scene.numFaces = 1;
    scene.isGazeDeviated = false;
    vi.stubGlobal('Worker', FakeWorker);
    stubGetter(HTMLMediaElement.prototype, 'readyState', 4);
    stubGetter(HTMLVideoElement.prototype, 'videoWidth', 640);
    stubGetter(HTMLVideoElement.prototype, 'videoHeight', 480);
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(async () => undefined);
    restore.push(() => play.mockRestore());
    Object.values(mocks).forEach((m) => m.mockClear());
  });

  afterEach(() => {
    while (restore.length) restore.pop()?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('a 6 s absence becomes one face_missing episode with snapshot evidence', async () => {
    const sink = makeSink();
    const { unmount } = mount(sink);
    await run(2_000); // face present
    const worker = FakeWorker.instances[0];
    expect(worker.detectCount).toBeGreaterThan(4);
    expect(sink.begin).not.toHaveBeenCalled();

    scene.numFaces = 0;
    const absentFrom = Date.now();
    await run(6_000);
    expect(sink.begin).toHaveBeenCalledTimes(1);
    const [type, opts] = sink.begin.mock.calls[0] as unknown as [
      string,
      { atWallMs: number; questionIndex: number },
    ];
    expect(type).toBe('face_missing');
    expect(opts.questionIndex).toBe(2);
    // The episode starts at the first missing frame, not when it was confirmed.
    expect(opts.atWallMs).toBeGreaterThanOrEqual(absentFrom);
    expect(opts.atWallMs).toBeLessThan(absentFrom + 500);
    expect(mocks.uploadProctorSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-1', questionIndex: 2, sequence: 1 }),
    );
    expect(sink.attachEvidence).toHaveBeenCalledWith('evt-1', 'proctoring/s-1/snap-1.jpg');

    scene.numFaces = 1;
    await run(2_000); // longer than the 1 s merge gap
    expect(sink.end).toHaveBeenCalledTimes(1);
    expect(sink.end.mock.calls[0][0]).toBe('evt-1');
    expect(sink.begin).toHaveBeenCalledTimes(1); // one absence = one episode

    unmount();
    expect(worker.terminated).toBe(true);
  });

  it('a second face for 3 s is a multiple_faces episode with evidence', async () => {
    const sink = makeSink();
    mount(sink);
    await run(500);
    scene.numFaces = 2;
    await run(3_000);
    expect(sink.begin.mock.calls.map((c) => c[0])).toEqual(['multiple_faces']);
    expect(sink.attachEvidence).toHaveBeenCalledWith('evt-1', 'proctoring/s-1/snap-1.jpg');
    expect(mocks.showToast).toHaveBeenCalled();
  });

  it('looking away for 4 s is a looking_away episode without a snapshot', async () => {
    const sink = makeSink();
    mount(sink);
    await run(500);
    scene.isGazeDeviated = true;
    await run(4_000);
    expect(sink.begin.mock.calls.map((c) => c[0])).toEqual(['looking_away']);
    expect(mocks.uploadProctorSnapshot).not.toHaveBeenCalled();
    scene.isGazeDeviated = false;
    await run(1_500);
    expect(sink.end).toHaveBeenCalledWith('evt-1', expect.anything());
  });

  it('short flickers under the minimum duration report nothing', async () => {
    const sink = makeSink();
    mount(sink);
    scene.numFaces = 0;
    await run(3_000); // < 5 s face_missing minimum
    scene.numFaces = 1;
    await run(2_000);
    scene.numFaces = 2;
    await run(1_000); // < 2 s multiple_faces minimum
    scene.numFaces = 1;
    await run(2_000);
    expect(sink.begin).not.toHaveBeenCalled();
  });
});
