import { WsException } from '@nestjs/websockets';
import { AudioIngressService } from './audio-ingress.service';
import { HandleAnswerFinalize } from './application/handle-answer-finalize';
import { HandleResumeReady } from './application/handle-resume-ready';

/**
 * Job 007 (tester, review round 2): hostile client-declared `turnId` values at
 * the two new realtime boundaries. Never a crash, never a replay or flush.
 */
const HOSTILE: unknown[] = [
  0,
  42,
  -1,
  NaN,
  { a: 1 },
  { trim: () => 't1' },
  ['t1'],
  true,
  Symbol.iterator,
  'x'.repeat(200_000),
];

function finalizeBuild() {
  const events = { transcript: jest.fn() };
  const ingress = new AudioIngressService({} as any, events as any);
  const ownership = {
    owned: jest.fn().mockResolvedValue({ status: 'interviewing' }),
  };
  const useCase = new HandleAnswerFinalize(ownership as any, ingress);
  const state = (ingress as any).state;
  state.beginTurn('s1', 'u1', 'q1', 't1');
  state.finalCoalesceBySession.set('s1:t1', 'held final');
  const client = { data: { userId: 'u1', sessionId: 's1' } } as any;
  return { useCase, events, client, state };
}

function resumeBuild() {
  const pending = {
    get: jest.fn().mockResolvedValue(null),
    peek: jest.fn().mockReturnValue(null),
    getLastDelivered: jest
      .fn()
      .mockResolvedValue({ turnId: 't1', questionId: 'q1' }),
  };
  const replay = jest.fn();
  const useCase = new HandleResumeReady(
    { owned: jest.fn().mockResolvedValue({ status: 'interviewing' }) } as any,
    pending as any,
    () => false,
    replay,
    { log: jest.fn(), warn: jest.fn(), error: jest.fn() } as any,
  );
  const client = { data: { userId: 'u1', sessionId: 's1' } } as any;
  return { useCase, replay, client };
}

describe('hostile turnId (job 007 round 2)', () => {
  it.each(HOSTILE.slice(0, 9).map((v, i) => [i, v]))(
    'answer:finalize rejects hostile turnId #%s with a WsException and flushes nothing',
    async (_i, turnId) => {
      const t = finalizeBuild();
      await expect(
        t.useCase.execute(t.client, { sessionId: 's1', turnId } as any),
      ).rejects.toBeInstanceOf(WsException);
      expect(t.events.transcript).not.toHaveBeenCalled();
      expect(t.state.finalCoalesceBySession.get('s1:t1')).toBe('held final');
    },
  );

  it('answer:finalize with a huge string turnId matches nothing and flushes nothing', async () => {
    const t = finalizeBuild();
    const result = await t.useCase.execute(t.client, {
      sessionId: 's1',
      turnId: 'x'.repeat(200_000),
    } as any);
    expect(result).toEqual({ flushed: false });
    expect(t.events.transcript).not.toHaveBeenCalled();
  });

  it.each(HOSTILE.slice(0, 9).map((v, i) => [i, v]))(
    'session:resume_ready ignores non-string turnId #%s without replaying or throwing',
    async (_i, turnId) => {
      const t = resumeBuild();
      const ack = await t.useCase.execute(t.client, {
        sessionId: 's1',
        turnId,
      } as any);
      expect(ack).toEqual({ acknowledged: true, replayed: 'none' });
      expect(t.replay).not.toHaveBeenCalled();
    },
  );

  it('session:resume_ready with a huge string turnId does not match and does not replay', async () => {
    const t = resumeBuild();
    const ack = await t.useCase.execute(t.client, {
      sessionId: 's1',
      turnId: 'x'.repeat(200_000),
    } as any);
    expect(ack).toEqual({ acknowledged: true, replayed: 'none' });
    expect(t.replay).not.toHaveBeenCalled();
  });

  it('session:resume_ready with the right turnId still replays once (control)', async () => {
    const t = resumeBuild();
    const ack = await t.useCase.execute(t.client, {
      sessionId: 's1',
      turnId: ' t1 ',
    } as any);
    expect(ack.replayed).toBe('last_delivered');
    expect(t.replay).toHaveBeenCalledTimes(1);
  });
});
