import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GetDeadLetterUseCase } from './get-dead-letter.use-case';
import { ID, mocks, row } from './dead-letter.fixture-spec';
import type { DeadLetterRow } from '../dead-letter.types';

function setup(current: DeadLetterRow | null = row()) {
  const m = mocks(current);
  return { useCase: new GetDeadLetterUseCase(m.deadLetters as never), ...m };
}

describe('GetDeadLetterUseCase', () => {
  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    await expect(setup(null).useCase.execute(ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(setup().useCase.execute('nope')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('redacts PII in the detail view (payload, error, headers)', async () => {
    const { useCase } = setup(
      row({
        headers: { authorization: 'Bearer abcdefghijkl', traceparent: 'tp' },
      }),
    );
    const detail = await useCase.execute(ID);
    expect(JSON.stringify(detail)).not.toContain('a@b.co');
    expect(detail.payload).toEqual({
      event_id: 'evt-1',
      payload: { sessionId: 'sess-1', email: '[redacted]' },
    });
    expect(detail.headers).toEqual({
      authorization: '[redacted]',
      traceparent: 'tp',
    });
    expect(detail.errorMessage).toBe('boom for [redacted]');
  });

  it('marks discarded rows as not replayable and redacts the message key', async () => {
    const { useCase } = setup(
      row({ resolution: 'discarded', message_key: 'a@b.co' }),
    );
    const detail = await useCase.execute(ID);
    expect(detail.replayable).toBe(false);
    expect(detail.status).toBe('discarded');
    expect(detail.messageKey).toBe('[redacted]');
  });
});
