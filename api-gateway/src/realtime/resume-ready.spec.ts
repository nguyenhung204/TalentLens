import { InterviewRealtimeLifecycleService } from './interview-realtime-lifecycle.service';

/**
 * Job 007 — `session:resume_ready` (the room is active again after a pause).
 * Real lifecycle service, every collaborator mocked.
 */
function build(status = 'interviewing') {
  const sessions = {
    getSession: jest.fn().mockResolvedValue({ user_id: 'u1', status }),
  };
  const grpc = {
    callNotifyCandidateEvent: jest.fn().mockResolvedValue({}),
    callSubmitAnswer: jest.fn().mockResolvedValue({}),
  };
  const pending = {
    get: jest.fn().mockResolvedValue(null),
    peek: jest.fn().mockReturnValue(null),
    getDelivered: jest.fn().mockResolvedValue(null),
    getLastDelivered: jest.fn().mockResolvedValue(null),
    acknowledge: jest.fn().mockResolvedValue(undefined),
    cache: jest.fn().mockResolvedValue('created'),
    clear: jest.fn(),
  };
  const audioIngress = {
    getStableConversationalContext: jest.fn().mockReturnValue(null),
    peekCoalescedFinal: jest.fn().mockReturnValue(undefined),
    discardUnacceptedFinals: jest.fn(),
    rotateListening: jest.fn(),
    flushCoalescedTranscript: jest.fn(),
    pauseInactivity: jest.fn(),
    resumeInactivity: jest.fn(),
    clearSession: jest.fn(),
  };
  const streams = { cancelTTS: jest.fn() };
  const tts = { request: jest.fn() };
  const events = {
    question: jest.fn(),
    interrupted: jest.fn(),
    resumed: jest.fn(),
    concluding: jest.fn(),
    terminated: jest.fn(),
    audioResponse: jest.fn(),
    ttsStream: jest.fn(),
    streamStatus: jest.fn(),
  };
  const svc = new InterviewRealtimeLifecycleService(
    sessions as any,
    grpc as any,
    pending as any,
    audioIngress as any,
    streams as any,
    tts as any,
    events as any,
  );
  const client = (data: Record<string, any> = {}) =>
    ({
      data: { userId: 'u1', sessionId: 's1', ...data },
      emit: jest.fn(),
    }) as any;
  return { svc, sessions, pending, streams, tts, events, client };
}

const QUESTION = {
  questionText: 'Tell me about a project you led',
  questionId: 'q1',
  turnId: 't1',
  topic: 'technical',
  voiceId: 'vi',
  status: 'published',
};

describe('session:resume_ready', () => {
  // (a) R-35
  it('R-35 sendResumed lifts the suspension but never asks the question', async () => {
    const t = build();
    t.svc.sendInterrupted('u1', { sessionId: 's1' });
    t.pending.get.mockResolvedValue(QUESTION);
    t.pending.peek.mockReturnValue(QUESTION);
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);

    t.svc.sendResumed('u1', { sessionId: 's1' });
    await new Promise((r) => setImmediate(r));

    expect(t.svc.isTtsSuspended('s1')).toBe(false);
    expect(t.events.resumed).toHaveBeenCalledTimes(1);
    expect(t.events.question).not.toHaveBeenCalled();
    expect(t.tts.request).not.toHaveBeenCalled();
  });

  // (b) R-42: the next question was generated while the candidate was away
  it('R-42 replays the pending question and acks pending', async () => {
    const t = build();
    t.pending.get.mockResolvedValue({ ...QUESTION, turnId: 't2', questionId: 'q2' });

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
      awaitingResponse: true,
    });

    expect(ack).toEqual({ acknowledged: true, replayed: 'pending' });
    expect(t.events.question).toHaveBeenCalledTimes(1);
    expect(t.events.question).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ turnId: 't2' }),
    );
    expect(t.tts.request).toHaveBeenCalledTimes(1);
  });

  // (c) R-35 / R-36 / R-41
  it('R-41 re-asks the last delivered question of the same turn and acks last_delivered', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
      awaitingResponse: false,
    });

    expect(ack).toEqual({ acknowledged: true, replayed: 'last_delivered' });
    expect(t.events.question).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ turnId: 't1', questionId: 'q1' }),
    );
    expect(t.tts.request).toHaveBeenCalledTimes(1);
  });

  // (d) R-42: the answer is still being processed
  it('R-42 awaitingResponse=true never re-asks the last delivered question', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
      awaitingResponse: true,
    });

    expect(ack).toEqual({ acknowledged: true, replayed: 'none' });
    expect(t.pending.getLastDelivered).not.toHaveBeenCalled();
    expect(t.events.question).not.toHaveBeenCalled();
  });

  // (e)
  it('R-45 a paused session is never re-asked', async () => {
    const t = build('paused');
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);
    t.pending.get.mockResolvedValue(QUESTION);

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
    });

    expect(ack.replayed).toBe('none');
    expect(t.events.question).not.toHaveBeenCalled();
  });

  it('a socket that has not joined the session is refused and nothing is replayed', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);

    const notJoined = await t.svc.handleResumeReady(
      t.client({ sessionId: undefined }),
      { sessionId: 's1', turnId: 't1' },
    );
    const otherSession = await t.svc.handleResumeReady(
      t.client({ sessionId: 's2' }),
      { sessionId: 's1', turnId: 't1' },
    );

    expect(notJoined).toEqual({ acknowledged: false, replayed: 'none' });
    expect(otherSession).toEqual({ acknowledged: false, replayed: 'none' });
    expect(t.events.question).not.toHaveBeenCalled();
  });

  it('a turnId different from the last delivered one is not re-asked', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 'tX',
    });

    expect(ack.replayed).toBe('none');
    expect(t.events.question).not.toHaveBeenCalled();
  });

  it('does nothing while the session is still suspended', async () => {
    const t = build();
    t.svc.sendInterrupted('u1', { sessionId: 's1' });
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
    });

    expect(ack.replayed).toBe('none');
    // Not acked: the client keeps retrying until the resume clears the pause.
    expect(ack.acknowledged).toBe(false);
    expect(t.events.question).not.toHaveBeenCalled();
  });

  it('a turnId that is not a string is ignored without throwing', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);
    for (const turnId of [42, { a: 1 }, ['t1'], true]) {
      const ack = await t.svc.handleResumeReady(t.client(), {
        sessionId: 's1',
        turnId,
      } as unknown as { sessionId: string; turnId: string });
      expect(ack).toEqual({ acknowledged: true, replayed: 'none' });
    }
    expect(t.events.question).not.toHaveBeenCalled();
  });

  // (f) idempotent: the client retries until it sees an ack
  it('R-35 two resume_ready for the same turn within 5 s replay once', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);
    const data = { sessionId: 's1', turnId: 't1', awaitingResponse: false };

    const first = await t.svc.handleResumeReady(t.client(), data);
    const second = await t.svc.handleResumeReady(t.client(), data);

    expect(first.replayed).toBe('last_delivered');
    expect(second).toEqual({ acknowledged: true, replayed: 'none' });
    expect(t.events.question).toHaveBeenCalledTimes(1);
    expect(t.tts.request).toHaveBeenCalledTimes(1);
  });

  it('R-44 a second pause re-opens the replay window', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);
    const data = { sessionId: 's1', turnId: 't1', awaitingResponse: false };

    await t.svc.handleResumeReady(t.client(), data);
    t.svc.sendInterrupted('u1', { sessionId: 's1' });
    t.svc.sendResumed('u1', { sessionId: 's1' });
    const again = await t.svc.handleResumeReady(t.client(), data);

    expect(again.replayed).toBe('last_delivered');
    expect(t.events.question).toHaveBeenCalledTimes(2);
  });

  it('a new pending question is not blocked by the previous turn replay', async () => {
    const t = build();
    t.pending.getLastDelivered.mockResolvedValue(QUESTION);
    await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
    });
    t.pending.get.mockResolvedValue({ ...QUESTION, turnId: 't2', questionId: 'q2' });

    const ack = await t.svc.handleResumeReady(t.client(), {
      sessionId: 's1',
      turnId: 't1',
    });

    expect(ack.replayed).toBe('pending');
  });
});
