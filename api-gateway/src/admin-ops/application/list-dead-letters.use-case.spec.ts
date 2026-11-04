import { ListDeadLettersUseCase } from './list-dead-letters.use-case';
import { mocks, row } from './dead-letter.fixture-spec';

describe('ListDeadLettersUseCase', () => {
  it('clamps pagination, escapes the search term and maps rows', async () => {
    const { deadLetters } = mocks();
    const useCase = new ListDeadLettersUseCase(deadLetters as never);
    deadLetters.list.mockResolvedValue({
      rows: [row()],
      total: 60,
      topics: ['session.completed'],
    });
    const page = await useCase.execute({
      status: 'open',
      topic: 'session.completed',
      q: '50%_x',
      limit: 500,
      offset: 25,
    });
    expect(deadLetters.list).toHaveBeenCalledWith({
      status: 'open',
      topic: 'session.completed',
      source: undefined,
      searchPattern: '%50\\%\\_x%',
      limit: 100,
      offset: 25,
    });
    expect(page.total).toBe(60);
    expect(page.limit).toBe(100);
    expect(page.topics).toEqual(['session.completed']);
    expect(page.items[0].eventId).toBe('evt-1');
    expect(page.items[0].errorMessage).toBe('boom for [redacted]');
  });

  it('defaults to open rows, limit 25, offset 0 and no search pattern', async () => {
    const { deadLetters } = mocks();
    const useCase = new ListDeadLettersUseCase(deadLetters as never);
    deadLetters.list.mockResolvedValue({ rows: [], total: 0, topics: [] });
    const page = await useCase.execute({});
    expect(deadLetters.list).toHaveBeenCalledWith({
      status: 'open',
      topic: undefined,
      source: undefined,
      searchPattern: undefined,
      limit: 25,
      offset: 0,
    });
    expect(page).toEqual({
      items: [],
      total: 0,
      limit: 25,
      offset: 0,
      topics: [],
    });
  });
});
