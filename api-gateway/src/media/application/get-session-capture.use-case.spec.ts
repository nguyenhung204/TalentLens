import { GetSessionCaptureUseCase } from './get-session-capture.use-case';

const SESSION_ID = 'session-1';

function setup() {
  const sessions = { findCaptureState: jest.fn().mockResolvedValue(null) };
  const useCase = new GetSessionCaptureUseCase(sessions as any);
  return { sessions, useCase };
}

describe('GetSessionCaptureUseCase', () => {
  it('defaults to no flags / no epoch when the session row is missing or not migrated', async () => {
    const { useCase } = setup();
    await expect(useCase.execute(SESSION_ID)).resolves.toEqual({
      captureFlags: [],
      recordingStartedAt: null,
    });
  });

  it('maps capture flags and the recording epoch to ISO', async () => {
    const { useCase, sessions } = setup();
    sessions.findCaptureState.mockResolvedValueOnce({
      capture_flags: ['screen_capture_unavailable'],
      recording_started_at: new Date('2026-10-18T09:59:00Z'),
    });
    await expect(useCase.execute(SESSION_ID)).resolves.toEqual({
      captureFlags: ['screen_capture_unavailable'],
      recordingStartedAt: '2026-10-18T09:59:00.000Z',
    });
    expect(sessions.findCaptureState).toHaveBeenCalledWith(SESSION_ID);
  });

  it('ignores a non-array capture_flags column', async () => {
    const { useCase, sessions } = setup();
    sessions.findCaptureState.mockResolvedValueOnce({
      capture_flags: 'oops' as never,
      recording_started_at: null,
    });
    await expect(useCase.execute(SESSION_ID)).resolves.toEqual({
      captureFlags: [],
      recordingStartedAt: null,
    });
  });
});
