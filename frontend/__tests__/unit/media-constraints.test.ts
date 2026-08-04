import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireInterviewMicrophone,
  buildInterviewAudioConstraints,
  INTERVIEW_AUDIO_CONSTRAINTS,
  INTERVIEW_AUDIO_CONSTRAINTS_SOFT,
  INTERVIEW_AUDIO_CONSTRAINTS_BASE,
  isUnsupportedConstraintError,
} from '@/lib/media-constraints';

describe('interview microphone constraints', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests browser speech processing and 16 kHz mono capture', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(acquireInterviewMicrophone()).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: INTERVIEW_AUDIO_CONSTRAINTS,
      video: false,
    });
    expect(INTERVIEW_AUDIO_CONSTRAINTS).toMatchObject({
      autoGainControl: true,
      noiseSuppression: true,
      echoCancellation: true,
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 16_000 },
    });
  });

  it('merges deviceId exact into each DSP profile attempt', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(
      acquireInterviewMicrophone({ deviceId: 'mic-42' }),
    ).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        ...INTERVIEW_AUDIO_CONSTRAINTS,
        deviceId: { exact: 'mic-42' },
      },
      video: false,
    });
  });

  it('buildInterviewAudioConstraints leaves base untouched without deviceId', () => {
    expect(buildInterviewAudioConstraints(INTERVIEW_AUDIO_CONSTRAINTS)).toEqual(
      INTERVIEW_AUDIO_CONSTRAINTS,
    );
    expect(
      buildInterviewAudioConstraints(INTERVIEW_AUDIO_CONSTRAINTS, {
        deviceId: '  ',
      }),
    ).toEqual(INTERVIEW_AUDIO_CONSTRAINTS);
  });

  it('retries soft DSP (keeps AEC/NS/AGC) when ideal constraints fail', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(
        new DOMException('Unsupported constraint', 'OverconstrainedError'),
      )
      .mockResolvedValueOnce(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(
      acquireInterviewMicrophone({ deviceId: 'mic-1' }),
    ).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: {
        ...INTERVIEW_AUDIO_CONSTRAINTS_SOFT,
        deviceId: { exact: 'mic-1' },
      },
      video: false,
    });
    expect(getUserMedia.mock.calls.some((call) => call[0]?.audio === true)).toBe(
      false,
    );
  });

  it('retries base DSP (AGC+NS) when soft profile including AEC fails', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(
        new DOMException('Unsupported', 'OverconstrainedError'),
      )
      .mockRejectedValueOnce(
        new DOMException('Unsupported', 'ConstraintNotSatisfiedError'),
      )
      .mockResolvedValueOnce(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(acquireInterviewMicrophone()).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenNthCalledWith(3, {
      audio: INTERVIEW_AUDIO_CONSTRAINTS_BASE,
      video: false,
    });
    expect(INTERVIEW_AUDIO_CONSTRAINTS_BASE).toMatchObject({
      autoGainControl: true,
      noiseSuppression: true,
    });
  });

  it('never falls back to bare audio:true when all DSP profiles fail', async () => {
    const error = new DOMException('Unsupported', 'OverconstrainedError');
    const getUserMedia = vi.fn().mockRejectedValue(error);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(acquireInterviewMicrophone()).rejects.toBe(error);
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    for (const call of getUserMedia.mock.calls) {
      expect(call[0].audio).not.toBe(true);
      expect(call[0].audio).toMatchObject({
        autoGainControl: true,
        noiseSuppression: true,
      });
    }
  });

  it('does not retry a denied permission prompt', async () => {
    const error = new DOMException('Permission denied', 'NotAllowedError');
    const getUserMedia = vi.fn().mockRejectedValue(error);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(acquireInterviewMicrophone()).rejects.toBe(error);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('detects unsupported-constraint DOMExceptions', () => {
    expect(
      isUnsupportedConstraintError(
        new DOMException('x', 'OverconstrainedError'),
      ),
    ).toBe(true);
    expect(
      isUnsupportedConstraintError(new DOMException('x', 'NotAllowedError')),
    ).toBe(false);
  });
});
