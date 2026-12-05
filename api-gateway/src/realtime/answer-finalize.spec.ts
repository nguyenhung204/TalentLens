import { WsException } from '@nestjs/websockets';
import { AudioIngressService } from './audio-ingress.service';
import { HandleAnswerFinalize } from './application/handle-answer-finalize';

/**
 * Job 007 — `answer:finalize` (Finish pressed). Real AudioIngressService and a
 * real IngressSessionState; only the transport (events) and ownership are fake.
 */
function build(status = 'interviewing') {
  const order: string[] = [];
  const events = {
    transcript: jest.fn((..._args: unknown[]) => {
      order.push('emit');
    }),
  };
  const ingress = new AudioIngressService({} as any, events as any);
  const ownership = { owned: jest.fn().mockResolvedValue({ status }) };
  const useCase = new HandleAnswerFinalize(ownership as any, ingress);
  const client = (data: Record<string, any> = {}) =>
    ({ data: { userId: 'u1', sessionId: 's1', ...data } }) as any;
  const state = (ingress as any).state;
  const hold = (turnId: string, text: string) =>
    state.finalCoalesceBySession.set(`s1:${turnId}`, text);
  const activate = (turnId: string, questionId = 'q1') =>
    state.beginTurn('s1', 'u1', questionId, turnId);
  return { useCase, events, ingress, order, client, hold, activate, state };
}

describe('answer:finalize', () => {
  it('R-06 flushes the held-back final of exactly the active turn', async () => {
    const t = build();
    t.activate('t2', 'q2');
    t.hold('t2', 'Hello, nghe tôi nói không?');
    t.hold('t1', 'old turn leftover');

    const result = await t.useCase.execute(t.client(), {
      sessionId: 's1',
      turnId: 't2',
    });

    expect(result).toEqual({ flushed: true });
    expect(t.events.transcript).toHaveBeenCalledTimes(1);
    expect(t.events.transcript).toHaveBeenCalledWith(
      'u1',
      'Hello, nghe tôi nói không?',
      true,
      'q2',
      't2',
    );
    // Drained for t2 only.
    expect(t.state.finalCoalesceBySession.has('s1:t2')).toBe(false);
    expect(t.state.finalCoalesceBySession.get('s1:t1')).toBe('old turn leftover');
  });

  it('R-06 does not flush another turn than the one asked for', async () => {
    const t = build();
    t.activate('t2');
    t.hold('t2', 'short final of the active turn');

    const result = await t.useCase.execute(t.client(), {
      sessionId: 's1',
      turnId: 't1',
    });

    expect(result).toEqual({ flushed: false });
    expect(t.events.transcript).not.toHaveBeenCalled();
    expect(t.state.finalCoalesceBySession.get('s1:t2')).toBe(
      'short final of the active turn',
    );
  });

  it('R-06 emits transcript:final before the ack resolves', async () => {
    const t = build();
    t.activate('t2');
    t.hold('t2', 'Hello, nghe tôi nói không?');

    const pending = t.useCase.execute(t.client(), { sessionId: 's1', turnId: 't2' });
    // Nothing is emitted synchronously; the ack is the promise settling.
    void pending.then(() => t.order.push('ack'));
    await pending;
    await Promise.resolve();

    expect(t.order).toEqual(['emit', 'ack']);
  });

  it('R-06 a turn that is not the active one resolves {flushed:false} and emits nothing', async () => {
    const t = build();
    // No active turn at all (e.g. TTS playing / not rotated yet).
    t.hold('t2', 'held');

    const result = await t.useCase.execute(t.client(), {
      sessionId: 's1',
      turnId: 't2',
    });

    expect(result).toEqual({ flushed: false });
    expect(t.events.transcript).not.toHaveBeenCalled();
  });

  it('R-06 an active turn with nothing held resolves {flushed:false}', async () => {
    const t = build();
    t.activate('t2');

    expect(
      await t.useCase.execute(t.client(), { sessionId: 's1', turnId: 't2' }),
    ).toEqual({ flushed: false });
    expect(t.events.transcript).not.toHaveBeenCalled();
  });

  it('R-06 a session that is not interviewing is not flushed', async () => {
    const t = build('paused');
    t.activate('t2');
    t.hold('t2', 'held');

    expect(
      await t.useCase.execute(t.client(), { sessionId: 's1', turnId: 't2' }),
    ).toEqual({ flushed: false });
    expect(t.events.transcript).not.toHaveBeenCalled();
  });

  it('R-06 a socket that has not joined the session is refused', async () => {
    const t = build();
    t.activate('t2');
    t.hold('t2', 'held');

    await expect(
      t.useCase.execute(t.client({ sessionId: undefined }), {
        sessionId: 's1',
        turnId: 't2',
      }),
    ).rejects.toThrow(WsException);
    await expect(
      t.useCase.execute(t.client({ sessionId: 's2' }), {
        sessionId: 's1',
        turnId: 't2',
      }),
    ).rejects.toThrow(WsException);
    await expect(
      t.useCase.execute(t.client({ userId: undefined }), {
        sessionId: 's1',
        turnId: 't2',
      }),
    ).rejects.toThrow(WsException);
    expect(t.events.transcript).not.toHaveBeenCalled();
  });

  it('R-06 requires a turnId', async () => {
    const t = build();
    await expect(
      t.useCase.execute(t.client(), { sessionId: 's1' }),
    ).rejects.toThrow('turnId required');
  });

  it('R-06 a turnId that is not a string is a WsException, not a TypeError', async () => {
    const t = build();
    for (const turnId of [42, { a: 1 }, ['t1'], true]) {
      await expect(
        t.useCase.execute(t.client(), {
          sessionId: 's1',
          turnId,
        } as unknown as { sessionId: string; turnId: string }),
      ).rejects.toThrow(WsException);
    }
    expect(t.events.transcript).not.toHaveBeenCalled();
  });
});
