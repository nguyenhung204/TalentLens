import { BadRequestException, ConflictException } from '@nestjs/common';
import { DiscardDeadLetterUseCase } from './discard-dead-letter.use-case';
import { ACTOR, ID, callOrder, mocks, row } from './dead-letter.fixture-spec';
import type { DeadLetterRow } from '../dead-letter.types';

function setup(current: DeadLetterRow | null = row()) {
  const m = mocks(current);
  const useCase = new DiscardDeadLetterUseCase(
    m.deadLetters as never,
    m.tx as never,
    m.audit as never,
  );
  return { useCase, ...m };
}

describe('DiscardDeadLetterUseCase', () => {
  it('requires a note to discard and records it in the audit log', async () => {
    const { useCase, audit, client, deadLetters } = setup();
    await expect(useCase.execute(ID, ACTOR, '')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(useCase.execute(ID, ACTOR, '  x ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(audit.record).not.toHaveBeenCalled();

    const result = await useCase.execute(ID, ACTOR, '  test data  ');
    expect(deadLetters.markDiscarded).toHaveBeenCalledWith(
      client,
      ID,
      ACTOR,
      'test data',
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'dead_letter.discard',
        payload: expect.objectContaining({ note: 'test data' }),
      }),
      client,
    );
    expect(result.status).toBe('discarded');
  });

  it('refuses to discard twice and maps a lost lock to 409', async () => {
    const already = setup(row({ resolution: 'discarded' }));
    await expect(already.useCase.execute(ID, ACTOR, 'again')).rejects.toThrow(
      new ConflictException('Dead letter is already discarded'),
    );
    expect(already.deadLetters.markDiscarded).not.toHaveBeenCalled();

    const raced = setup();
    raced.deadLetters.lockByIdNoWait.mockRejectedValueOnce(
      Object.assign(new Error('could not obtain lock'), { code: '55P03' }),
    );
    await expect(raced.useCase.execute(ID, ACTOR, 'a note')).rejects.toThrow(
      new ConflictException('Another operator is handling this event'),
    );
  });

  it('keeps the side-effect order: lock -> markDiscarded -> audit inside the tx, then commit', async () => {
    const ctx = setup();
    await ctx.useCase.execute(ID, ACTOR, 'keep this');
    expect(callOrder(ctx.tx.execute)).toBeLessThan(
      callOrder(ctx.deadLetters.lockByIdNoWait),
    );
    expect(callOrder(ctx.deadLetters.lockByIdNoWait)).toBeLessThan(
      callOrder(ctx.deadLetters.markDiscarded),
    );
    expect(callOrder(ctx.deadLetters.markDiscarded)).toBeLessThan(
      callOrder(ctx.audit.record),
    );
    expect(callOrder(ctx.audit.record)).toBeLessThan(callOrder(ctx.commit));
    expect(ctx.deadLetters.findById).not.toHaveBeenCalled();
  });
});
