import { ConflictException } from '@nestjs/common';
import { ReplayDeadLetterUseCase } from './replay-dead-letter.use-case';
import { ACTOR, ID, callOrder, mocks, row } from './dead-letter.fixture-spec';
import type { DeadLetterRow } from '../dead-letter.types';

function setup(current: DeadLetterRow | null = row()) {
  const m = mocks(current);
  const useCase = new ReplayDeadLetterUseCase(
    m.deadLetters as never,
    m.outboxEvents as never,
    m.processedEvents as never,
    m.tx as never,
    m.audit as never,
    m.producer as never,
  );
  return { useCase, ...m };
}

describe('ReplayDeadLetterUseCase', () => {
  it('replays to the original topic with original key/headers plus x-replayed-by, and audits', async () => {
    const { useCase, producer, audit, client, deadLetters } = setup();
    const result = await useCase.execute(ID, ACTOR);

    expect(producer.send).toHaveBeenCalledTimes(1);
    const sent = producer.send.mock.calls[0][0];
    expect(sent.topic).toBe('session.completed');
    expect(sent.messages[0].key).toBe('sess-1');
    expect(sent.messages[0].value).toBe(row().payload);
    expect(sent.messages[0].headers).toEqual({
      traceparent: 'tp',
      'x-replayed-by': ACTOR,
      'x-replayed-from': ID,
      'x-replay-count': '1',
    });
    expect(deadLetters.markReplayed).toHaveBeenCalledWith(client, ID, ACTOR);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: ACTOR,
        action: 'dead_letter.replay',
        entityId: ID,
        payload: expect.objectContaining({
          topic: 'session.completed',
          via: 'kafka',
        }),
      }),
      client,
    );
    expect(result.status).toBe('replayed');
  });

  it('clears the gateway processed marker only for events the gateway parked', async () => {
    const ai = setup();
    await ai.useCase.execute(ID, ACTOR);
    expect(ai.processedEvents.clearGatewayMarker).not.toHaveBeenCalled();

    const gw = setup(row({ origin_service: 'api-gateway' }));
    await gw.useCase.execute(ID, ACTOR);
    expect(gw.processedEvents.clearGatewayMarker).toHaveBeenCalledWith('evt-1');
  });

  it('re-arms a failed outbox row instead of publishing directly', async () => {
    const outboxId = '33333333-3333-4333-8333-333333333333';
    const { useCase, producer, client, outboxEvents } = setup(
      row({
        source: 'api-gateway.outbox',
        event_id: outboxId,
        origin_service: null,
      }),
    );
    await useCase.execute(ID, ACTOR);
    expect(outboxEvents.resetFailedToPending).toHaveBeenCalledWith(
      client,
      outboxId,
    );
    expect(producer.send).not.toHaveBeenCalled();
  });

  it('refuses to replay a discarded event', async () => {
    const { useCase, producer } = setup(row({ resolution: 'discarded' }));
    await expect(useCase.execute(ID, ACTOR)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(producer.send).not.toHaveBeenCalled();
  });

  it('maps a concurrent operator lock to 409', async () => {
    const { useCase, deadLetters } = setup();
    deadLetters.lockByIdNoWait.mockImplementationOnce(async () => {
      throw Object.assign(new Error('could not obtain lock'), {
        code: '55P03',
      });
    });
    await expect(useCase.execute(ID, ACTOR)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('keeps the side-effect order: marker cleared BEFORE the tx; lock -> Kafka publish -> markReplayed -> audit INSIDE the tx, then commit', async () => {
    const ctx = setup(row({ origin_service: 'api-gateway' }));
    const { useCase, deadLetters, processedEvents, tx, producer, audit } = ctx;
    await useCase.execute(ID, ACTOR, true);

    // pre-tx: preview, then the processed marker
    expect(callOrder(deadLetters.findById)).toBeLessThan(
      callOrder(processedEvents.clearGatewayMarker),
    );
    expect(callOrder(processedEvents.clearGatewayMarker)).toBeLessThan(
      callOrder(tx.execute),
    );
    // inside tx: lock is the first statement, republish stays in the tx (I2)
    expect(callOrder(tx.execute)).toBeLessThan(
      callOrder(deadLetters.lockByIdNoWait),
    );
    expect(callOrder(deadLetters.lockByIdNoWait)).toBeLessThan(
      callOrder(producer.send),
    );
    expect(callOrder(producer.send)).toBeLessThan(
      callOrder(deadLetters.markReplayed),
    );
    expect(callOrder(deadLetters.markReplayed)).toBeLessThan(
      callOrder(audit.record),
    );
    expect(callOrder(audit.record)).toBeLessThan(callOrder(ctx.commit));
    expect(deadLetters.lockByIdNoWait).toHaveBeenCalledWith(ctx.client, ID);
    expect(audit.record.mock.calls[0][1]).toBe(ctx.client);
    expect(audit.record.mock.calls[0][0].payload).toEqual(
      expect.objectContaining({ batch: true, replayCount: 1 }),
    );
  });

  it('re-checks the locked row: a discard that won the race makes the replay 409 without publishing', async () => {
    const ctx = setup();
    ctx.deadLetters.lockByIdNoWait.mockResolvedValue(
      row({ resolution: 'discarded' }),
    );
    await expect(ctx.useCase.execute(ID, ACTOR)).rejects.toThrow(
      new ConflictException('Dead letter was discarded and cannot be replayed'),
    );
    expect(ctx.producer.send).not.toHaveBeenCalled();
    expect(ctx.commit).not.toHaveBeenCalled();
  });
});
