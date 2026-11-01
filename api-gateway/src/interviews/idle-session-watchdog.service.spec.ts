import {
  IDLE_DISCONNECT_SECONDS,
  IDLE_SERVER_GRACE_SECONDS,
  IDLE_TIMEOUT_REASON,
  IdleSessionWatchdogService,
} from './idle-session-watchdog.service';

function build(
  idle: { id: string; user_id: string; current_question_index: number }[],
) {
  const sessions = {
    findIdleInterviewing: jest.fn().mockResolvedValue(idle),
    isIdleInterviewing: jest.fn().mockResolvedValue(true),
  };
  const proctoring = { interruptSession: jest.fn().mockResolvedValue({}) };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const service = new IdleSessionWatchdogService(
    config as never,
    sessions as never,
    proctoring as never,
  );
  return { service, sessions, proctoring };
}

describe('IdleSessionWatchdogService', () => {
  it('waits longer than the browser rule before acting', () => {
    expect(IDLE_DISCONNECT_SECONDS).toBe(180);
    expect(IDLE_SERVER_GRACE_SECONDS).toBeGreaterThan(0);
  });

  it('pauses each idle session through the interrupt path with the idle reason', async () => {
    const { service, sessions, proctoring } = build([
      { id: 's1', user_id: 'u1', current_question_index: 4 },
      { id: 's2', user_id: 'u2', current_question_index: 0 },
    ]);
    const paused = await service.tick();

    expect(sessions.findIdleInterviewing).toHaveBeenCalledWith(
      IDLE_DISCONNECT_SECONDS + IDLE_SERVER_GRACE_SECONDS,
      50,
    );
    expect(proctoring.interruptSession).toHaveBeenCalledWith('u1', 's1', {
      reasons: [IDLE_TIMEOUT_REASON],
      question_index: 4,
    });
    expect(paused).toEqual(['s1', 's2']);
  });

  it('keeps going when one session fails to pause', async () => {
    const { service, proctoring } = build([
      { id: 's1', user_id: 'u1', current_question_index: 1 },
      { id: 's2', user_id: 'u2', current_question_index: 2 },
    ]);
    proctoring.interruptSession.mockRejectedValueOnce(new Error('locked'));
    await expect(service.tick()).resolves.toEqual(['s2']);
  });

  it('skips a session that got input after the scan (stale batch)', async () => {
    const { service, sessions, proctoring } = build([
      { id: 's1', user_id: 'u1', current_question_index: 1 },
      { id: 's2', user_id: 'u2', current_question_index: 2 },
    ]);
    sessions.isIdleInterviewing.mockResolvedValueOnce(false);
    await expect(service.tick()).resolves.toEqual(['s2']);
    expect(proctoring.interruptSession).toHaveBeenCalledTimes(1);
    expect(proctoring.interruptSession).toHaveBeenCalledWith(
      'u2',
      's2',
      expect.any(Object),
    );
  });

  it('does nothing when no session is idle', async () => {
    const { service, proctoring } = build([]);
    await expect(service.tick()).resolves.toEqual([]);
    expect(proctoring.interruptSession).not.toHaveBeenCalled();
  });

  it('does not overlap two ticks', async () => {
    const { service, sessions } = build([]);
    let release!: () => void;
    sessions.findIdleInterviewing.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => resolve([]);
      }),
    );
    const first = service.tick();
    await expect(service.tick()).resolves.toEqual([]);
    release();
    await first;
    expect(sessions.findIdleInterviewing).toHaveBeenCalledTimes(1);
  });
});
