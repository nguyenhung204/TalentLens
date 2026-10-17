import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/interviews/api', () => ({
  finalizeInterviewMedia: vi.fn(),
  reserveInterviewMediaChunk: vi.fn(),
  uploadInterviewMediaChunk: vi.fn(),
  verifyInterviewMediaChunk: vi.fn(),
}));
vi.mock('@/lib/interview/media-spill-store', () => ({
  createIndexedDbSpillStore: () => null,
}));

import { useInterviewMedia } from '@/hooks/use-interview-media';

describe('useInterviewMedia capture', () => {
  const cameraTrack = { stop: vi.fn() };
  const camera = {
    getTracks: () => [cameraTrack],
  } as unknown as MediaStream;
  let getDisplayMedia: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    cameraTrack.stop.mockClear();
    getDisplayMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => camera),
        getDisplayMedia,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stops the camera when the candidate cancels screen sharing (H9)', async () => {
    const denied = new DOMException('Permission denied', 'NotAllowedError');
    getDisplayMedia.mockRejectedValue(denied);
    const { result } = renderHook(() =>
      useInterviewMedia({ sessionId: 's-1', questionIndex: 0 }),
    );

    let caught: unknown;
    await act(async () => {
      try {
        await result.current.startRecording();
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBe(denied);
    expect(cameraTrack.stop).toHaveBeenCalledTimes(1);
    expect(result.current.cameraStream).toBeNull();
  });
});
