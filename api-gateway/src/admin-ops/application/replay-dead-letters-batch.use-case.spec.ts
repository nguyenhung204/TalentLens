import { BadRequestException } from '@nestjs/common';
import { ReplayDeadLettersBatchUseCase } from './replay-dead-letters-batch.use-case';
import { ACTOR, ID } from './dead-letter.fixture-spec';

const OTHER = '55555555-5555-4555-8555-555555555555';

function setup(replay = jest.fn().mockResolvedValue({ id: ID })) {
  const useCase = new ReplayDeadLettersBatchUseCase({
    execute: replay,
  } as never);
  return { useCase, replay };
}

describe('ReplayDeadLettersBatchUseCase', () => {
  it('caps batch replay at 100 ids and reports per-id results', async () => {
    const { useCase } = setup();
    const many = Array.from(
      { length: 101 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    await expect(useCase.execute(many, ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(useCase.execute([], ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    const results = await useCase.execute([ID, ID], ACTOR);
    expect(results).toEqual([{ id: ID, ok: true }]);
  });

  it('validates every id before replaying anything', async () => {
    const { useCase, replay } = setup();
    await expect(useCase.execute([ID, 'nope'], ACTOR)).rejects.toThrow(
      new BadRequestException('Invalid dead letter id'),
    );
    expect(replay).not.toHaveBeenCalled();
  });

  it('replays sequentially with batch=true and keeps going after a failure', async () => {
    const replay = jest
      .fn()
      .mockRejectedValueOnce(new Error('Dead letter not found'))
      .mockResolvedValueOnce({ id: OTHER });
    const { useCase } = setup(replay);
    const results = await useCase.execute([ID, OTHER], ACTOR);
    expect(results).toEqual([
      { id: ID, ok: false, error: 'Dead letter not found' },
      { id: OTHER, ok: true },
    ]);
    expect(replay).toHaveBeenNthCalledWith(1, ID, ACTOR, true);
    expect(replay).toHaveBeenNthCalledWith(2, OTHER, ACTOR, true);
  });
});
