import {
  SESSION_ACTIVITY_THROTTLE_MS,
  SESSION_INPUT_THROTTLE_MS,
  SessionActivityTracker,
} from './session-activity-tracker';

describe('SessionActivityTracker', () => {
  function build() {
    const sessions = {
      touchLastActivity: jest.fn().mockResolvedValue(undefined),
      touchLastInput: jest.fn().mockResolvedValue(undefined),
    };
    const tracker = new SessionActivityTracker(sessions as never);
    let clock = 1_000_000;
    tracker.now = () => clock;
    return {
      tracker,
      sessions,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  it('writes once per throttle window while chunks keep arriving', () => {
    const { tracker, sessions, advance } = build();
    for (let i = 0; i < 100; i++) {
      tracker.touch('s1');
      advance(100);
    }
    // 100 chunks over 10 s -> one write.
    expect(sessions.touchLastActivity).toHaveBeenCalledTimes(1);
    advance(SESSION_ACTIVITY_THROTTLE_MS);
    tracker.touch('s1');
    expect(sessions.touchLastActivity).toHaveBeenCalledTimes(2);
  });

  it('throttles per session', () => {
    const { tracker, sessions } = build();
    tracker.touch('s1');
    tracker.touch('s2');
    tracker.touch('s1');
    expect(sessions.touchLastActivity.mock.calls).toEqual([['s1'], ['s2']]);
  });

  it('force (join) and release (disconnect) always write', () => {
    const { tracker, sessions } = build();
    tracker.touch('s1');
    tracker.touch('s1', true);
    tracker.release('s1');
    expect(sessions.touchLastActivity).toHaveBeenCalledTimes(3);
    // After release the window restarts: next chunk writes immediately.
    tracker.touch('s1');
    expect(sessions.touchLastActivity).toHaveBeenCalledTimes(4);
  });

  it('never throws into the audio path when the write fails', async () => {
    const { tracker, sessions } = build();
    sessions.touchLastActivity.mockRejectedValueOnce(new Error('db down'));
    jest
      .spyOn((tracker as any).logger, 'error')
      .mockImplementation(() => undefined);
    expect(() => tracker.touch('s1')).not.toThrow();
    await Promise.resolve();
  });

  it('ignores sockets that have not joined a session', () => {
    const { tracker, sessions } = build();
    tracker.touch(undefined);
    tracker.release(undefined);
    expect(sessions.touchLastActivity).not.toHaveBeenCalled();
  });
});

describe('SessionActivityTracker.touchInput', () => {
  function build() {
    const sessions = {
      touchLastActivity: jest.fn().mockResolvedValue(undefined),
      touchLastInput: jest.fn().mockResolvedValue(undefined),
    };
    const tracker = new SessionActivityTracker(sessions as never);
    let clock = 1_000_000;
    tracker.now = () => clock;
    return {
      tracker,
      sessions,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  it('audio chunks (touch) never count as input', () => {
    const { tracker, sessions } = build();
    for (let i = 0; i < 50; i++) tracker.touch('s1');
    expect(sessions.touchLastInput).not.toHaveBeenCalled();
  });

  it('writes input at most once per window and per session', () => {
    const { tracker, sessions, advance } = build();
    tracker.touchInput('s1');
    tracker.touchInput('s1');
    tracker.touchInput('s2');
    expect(sessions.touchLastInput).toHaveBeenCalledTimes(2);
    advance(SESSION_INPUT_THROTTLE_MS);
    tracker.touchInput('s1');
    expect(sessions.touchLastInput).toHaveBeenCalledTimes(3);
  });

  it('ignores a missing session id', () => {
    const { tracker, sessions } = build();
    tracker.touchInput(undefined);
    expect(sessions.touchLastInput).not.toHaveBeenCalled();
  });
});
