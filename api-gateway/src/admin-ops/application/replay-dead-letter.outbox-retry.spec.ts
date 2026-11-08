import { ReplayDeadLetterUseCase } from './replay-dead-letter.use-case';
import { ACTOR, ID, mocks, row } from './dead-letter.fixture-spec';
import type { DeadLetterRow } from '../dead-letter.types';

const OUTBOX_ID = '33333333-3333-4333-8333-333333333333';

function setup(current: DeadLetterRow) {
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

const outboxRow = (extra: Partial<DeadLetterRow> = {}) =>
  row({
    source: 'api-gateway.outbox',
    event_id: OUTBOX_ID,
    origin_service: null,
    ...extra,
  });

const notFailed = {
  status: 409,
  response: expect.objectContaining({ code: 'NOT_FAILED' }),
};

/**
 * Round 2: two admins retry the same outbox event (E5, DLQ branch). The loser
 * locks the dead letter after the winner committed; it must answer 409, not
 * fall through to a direct Kafka publish (duplicate message + second audit).
 */
describe('ReplayDeadLetterUseCase from the outbox retry (requireFailedOutbox)', () => {
  it('409 NOT_FAILED when the dead letter was replayed meanwhile', async () => {
    const f = setup(outboxRow());
    f.deadLetters.lockByIdNoWait.mockResolvedValueOnce(
      outboxRow({ resolution: 'replayed' }),
    );
    await expect(
      f.useCase.execute(ID, ACTOR, false, { requireFailedOutbox: true }),
    ).rejects.toMatchObject(notFailed);
    expect(f.producer.send).not.toHaveBeenCalled();
    expect(f.outboxEvents.resetFailedToPending).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('409 NOT_FAILED when the outbox row is no longer failed (reset = 0)', async () => {
    const f = setup(outboxRow());
    f.outboxEvents.resetFailedToPending.mockResolvedValueOnce(0);
    await expect(
      f.useCase.execute(ID, ACTOR, false, { requireFailedOutbox: true }),
    ).rejects.toMatchObject(notFailed);
    expect(f.producer.send).not.toHaveBeenCalled();
    expect(f.deadLetters.markReplayed).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('the winner still re-arms the outbox and audits once', async () => {
    const f = setup(outboxRow());
    await f.useCase.execute(ID, ACTOR, false, { requireFailedOutbox: true });
    expect(f.outboxEvents.resetFailedToPending).toHaveBeenCalledWith(
      f.client,
      OUTBOX_ID,
    );
    expect(f.producer.send).not.toHaveBeenCalled();
    expect(f.audit.record).toHaveBeenCalledTimes(1);
  });

  it('without the option the DLQ console keeps its Kafka fallback', async () => {
    const f = setup(outboxRow());
    f.outboxEvents.resetFailedToPending.mockResolvedValueOnce(0);
    await f.useCase.execute(ID, ACTOR);
    expect(f.producer.send).toHaveBeenCalledTimes(1);
  });
});
