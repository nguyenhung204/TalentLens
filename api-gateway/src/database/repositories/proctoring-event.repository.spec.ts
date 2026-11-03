import {
  ProctoringEventRepository,
  type ProctoringEventWrite,
} from './proctoring-event.repository';
import { DatabaseService } from '../database.service';

const event = (
  overrides: Partial<ProctoringEventWrite> = {},
): ProctoringEventWrite => ({
  clientEventId: 'ep-1',
  type: 'multiple_faces',
  severity: 'critical',
  startedAtMs: 1000,
  endedAtMs: 4000,
  durationMs: 3000,
  occurredAt: '2026-10-18T10:00:00.000Z',
  questionIndex: 2,
  evidenceObjectKey: null,
  meta: { a: 1 },
  ...overrides,
});

describe('ProctoringEventRepository', () => {
  const query = jest.fn();
  const repository = new ProctoringEventRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('upserts idempotently on (session, clientEventId) and protects server rows', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await repository.upsertClientEvents(client as never, 's1', [
      event(),
      event({ clientEventId: 'ep-2', evidenceObjectKey: 'k' }),
    ]);

    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(
      'ON CONFLICT (session_id, client_event_id) DO UPDATE',
    );
    expect(sql).toContain("proctoring_events.source = 'client'");
    expect(params).toHaveLength(1 + 2 * 11);
    // [sessionId, id, type, severity, started, ended, duration, occurredAt, ...]
    expect(params.slice(0, 8)).toEqual([
      's1',
      'ep-1',
      'multiple_faces',
      'critical',
      1000,
      4000,
      3000,
      '2026-10-18T10:00:00.000Z',
    ]);
    expect(params[1 + 11 + 8]).toBe('k');
    expect(params[10]).toBe(JSON.stringify({ a: 1 }));
  });

  it('reads recent/total counts as numbers', async () => {
    query.mockResolvedValue({ rows: [{ recent: '3', total: '10' }] });
    await expect(repository.getSessionStats('s1')).resolves.toEqual({
      recent: 3,
      total: 10,
    });
    expect(String(query.mock.calls[0][0])).toContain('COUNT(*) FILTER');
  });

  it('limits and orders the review read on the recording timeline', async () => {
    query.mockResolvedValue({ rows: [] });
    await repository.listForReview('s1', 5000);
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('ORDER BY started_at_ms ASC NULLS LAST');
    expect(sql).toContain('LIMIT 5000');
    expect(values).toEqual(['s1']);
  });
});
