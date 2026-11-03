import { AbandonedSessionRepository } from './abandoned-session.repository';
import { DatabaseService } from '../database.service';

describe('AbandonedSessionRepository', () => {
  const repository = new AbandonedSessionRepository({} as DatabaseService);
  const clientWith = (result: object) => ({
    query: jest.fn().mockResolvedValue(result),
  });

  it('claims stale candidates with SKIP LOCKED using the given thresholds', async () => {
    const client = clientWith({ rows: [{ id: 's1' }] });
    const rows = await repository.claimStale(client as never, 30, 60, 50);

    expect(rows).toEqual([{ id: 's1' }]);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('FOR UPDATE OF s SKIP LOCKED');
    expect(sql).toContain(
      'GREATEST(s.last_activity_at, s.paused_at, s.started_at, s.created_at)',
    );
    expect(params).toEqual([30, 60, 50]);
  });

  it('closes an answered session to awaiting_media, guarded by status', async () => {
    const client = clientWith({ rowCount: 1 });
    await expect(
      repository.markAwaitingMedia(client as never, 's1', 'abandoned_timeout'),
    ).resolves.toBe(1);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'awaiting_media'");
    expect(sql).toContain("status IN ('interviewing', 'paused')");
    expect(params).toEqual(['s1', 'abandoned_timeout']);
  });

  it('forfeits an unanswered session and reports a lost race as 0 rows', async () => {
    const client = clientWith({ rowCount: 0 });
    await expect(
      repository.markForfeited(client as never, 's1', 'abandoned_timeout'),
    ).resolves.toBe(0);
    const sql = client.query.mock.calls[0][0] as string;
    expect(sql).toContain("SET status = 'forfeited'");
    expect(sql).toContain('completed_at = COALESCE(completed_at, NOW())');
  });

  it('fails one closeout only while it is awaiting_media for the marker', async () => {
    const client = clientWith({ rows: [{ id: 's1', organization_id: 'o' }] });
    const rows = await repository.failCloseoutForSession(
      client as never,
      'abandoned_timeout',
      's1',
    );
    expect(rows).toHaveLength(1);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'evaluation_failed'");
    expect(sql).toContain("s.status = 'awaiting_media'");
    expect(sql).toContain('s.last_interrupt_reason = $1');
    expect(params).toEqual(['abandoned_timeout', 's1']);
  });

  it('sweeps stale closeouts with SKIP LOCKED past the grace period', async () => {
    const client = clientWith({ rows: [] });
    await repository.failStaleCloseouts(
      client as never,
      'abandoned_timeout',
      90,
      50,
    );
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'evaluation_failed'");
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('make_interval(mins => $2)');
    expect(params).toEqual(['abandoned_timeout', 90, 50]);
  });
});
