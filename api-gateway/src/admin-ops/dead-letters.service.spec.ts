import { DeadLettersService, replayHeaders } from './dead-letters.service';
import type { DeadLetterRow } from './dead-letter.types';

const ID = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';

function row(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
  return {
    id: ID,
    source: 'kafka.dlq',
    event_id: 'session.completed.dlq:0:42',
    topic: 'session.completed',
    aggregate_type: null,
    aggregate_id: 'sess-1',
    event_type: 'session.completed',
    payload: null,
    error_message: '',
    retry_count: 5,
    failed_at: new Date('2026-10-18T09:00:00Z'),
    resolved_at: null,
    resolution: null,
    resolved_by: null,
    resolution_note: null,
    replay_count: 0,
    last_replayed_at: null,
    origin_service: 'ai-service',
    original_event_id: 'evt-1',
    message_key: 'sess-1',
    headers: {},
    ...overrides,
  };
}

/** The facade only delegates; behaviour is specified per use-case in `application/`. */
function setup() {
  const list = { execute: jest.fn().mockResolvedValue('page') };
  const get = { execute: jest.fn().mockResolvedValue('detail') };
  const replay = { execute: jest.fn().mockResolvedValue('replayed') };
  const batch = { execute: jest.fn().mockResolvedValue('results') };
  const discard = { execute: jest.fn().mockResolvedValue('discarded') };
  const service = new DeadLettersService(
    list as never,
    get as never,
    replay as never,
    batch as never,
    discard as never,
  );
  return { service, list, get, replay, batch, discard };
}

describe('DeadLettersService (facade)', () => {
  it('list delegates to ListDeadLettersUseCase', async () => {
    const { service, list } = setup();
    const filter = { status: 'open' as const, limit: 10 };
    await expect(service.list(filter)).resolves.toBe('page');
    expect(list.execute).toHaveBeenCalledWith(filter);
  });

  it('detail delegates to GetDeadLetterUseCase', async () => {
    const { service, get } = setup();
    await expect(service.detail(ID)).resolves.toBe('detail');
    expect(get.execute).toHaveBeenCalledWith(ID);
  });

  it('replay delegates to ReplayDeadLetterUseCase (batch defaults to false)', async () => {
    const { service, replay } = setup();
    await expect(service.replay(ID, ACTOR)).resolves.toBe('replayed');
    expect(replay.execute).toHaveBeenCalledWith(ID, ACTOR, false);
    await service.replay(ID, ACTOR, true);
    expect(replay.execute).toHaveBeenLastCalledWith(ID, ACTOR, true);
  });

  it('discard delegates to DiscardDeadLetterUseCase with the raw note', async () => {
    const { service, discard } = setup();
    await expect(service.discard(ID, ACTOR, '  note ')).resolves.toBe(
      'discarded',
    );
    expect(discard.execute).toHaveBeenCalledWith(ID, ACTOR, '  note ');
  });

  it('replayBatch delegates to ReplayDeadLettersBatchUseCase', async () => {
    const { service, batch } = setup();
    await expect(service.replayBatch([ID], ACTOR)).resolves.toBe('results');
    expect(batch.execute).toHaveBeenCalledWith([ID], ACTOR);
  });
});

describe('replayHeaders', () => {
  it('drops x-dlq-* and previous replay headers', () => {
    const headers = replayHeaders(
      row({
        replay_count: 2,
        headers: { 'x-replayed-by': 'old', 'x-dlq-reason': 'r', a: '1' },
      }),
      ACTOR,
    );
    expect(headers).toEqual({
      a: '1',
      'x-replayed-by': ACTOR,
      'x-replayed-from': ID,
      'x-replay-count': '3',
    });
  });
});
