import { ProcessedEventRepository } from './processed-event.repository';
import { DatabaseService } from '../database.service';

describe('ProcessedEventRepository', () => {
  const query = jest.fn();
  const repository = new ProcessedEventRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('reports whether an event id was already processed', async () => {
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(repository.exists('event-123')).resolves.toBe(false);
    expect(query).toHaveBeenCalledWith(
      'SELECT 1 FROM processed_events WHERE event_id = $1',
      ['event-123'],
    );

    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ '1': 1 }] });
    await expect(repository.exists('event-123')).resolves.toBe(true);
  });

  it('inserts with ON CONFLICT DO NOTHING for race safety', async () => {
    query.mockResolvedValue({ rowCount: 1 });
    await repository.markProcessed('event-456', 'cv.processed');
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO processed_events');
    expect(sql).toContain('ON CONFLICT (event_id) DO NOTHING');
    expect(params).toEqual(['event-456', 'cv.processed']);
  });

  it('never clears ai-service markers', async () => {
    query.mockResolvedValue({ rowCount: 1 });
    await repository.clearGatewayMarker('evt-1');
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('DELETE FROM processed_events');
    expect(sql).toContain("event_id NOT LIKE 'ai-service:%'");
    expect(params).toEqual(['evt-1']);
  });

  it('cleans gateway and ai-service rows by their own TTLs', async () => {
    query.mockResolvedValue({ rowCount: 3 });

    await expect(
      repository.deleteExpired(72, 168, 'ai-service:%'),
    ).resolves.toBe(3);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('DELETE FROM processed_events');
    expect(sql).toMatch(
      /event_id NOT LIKE \$3\s+AND processed_at < NOW\(\) - INTERVAL '1 hour' \* \$1/,
    );
    expect(sql).toMatch(
      /event_id LIKE \$3\s+AND processed_at < NOW\(\) - INTERVAL '1 hour' \* \$2/,
    );
    expect(params).toEqual([72, 168, 'ai-service:%']);
  });
});
