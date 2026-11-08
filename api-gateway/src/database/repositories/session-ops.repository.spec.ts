import { SessionOpsRepository } from './session-ops.repository';
import { OpsStatusRepository } from './ops-status.repository';
import { DatabaseService } from '../database.service';

describe('SessionOpsRepository', () => {
  const query = jest.fn();
  const repository = new SessionOpsRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('probes for the optional transcript_corrections table', async () => {
    query.mockResolvedValueOnce({ rows: [{ present: true }] });
    await expect(repository.hasTranscriptCorrectionsTable()).resolves.toBe(
      true,
    );
    expect(query.mock.calls[0][0]).toContain('to_regclass');

    query.mockResolvedValueOnce({ rows: [] });
    await expect(repository.hasTranscriptCorrectionsTable()).resolves.toBe(
      false,
    );
  });

  it('lists problem sessions, degrading transcript_dirty to FALSE without the table', async () => {
    query.mockResolvedValue({ rows: [{ id: 's1', total_count: 1 }] });
    const base = {
      statuses: ['evaluation_failed'],
      completedStatuses: ['completed'],
      integrityGraceMinutes: 15,
      lookbackDays: 30,
      limit: 20,
      offset: 40,
    };

    await expect(
      repository.listProblemSessions({
        ...base,
        hasTranscriptCorrections: false,
      }),
    ).resolves.toEqual({ rows: [{ id: 's1', total_count: 1 }], total: 1 });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WITH base');
    expect(sql).toContain('FALSE AS transcript_dirty');
    expect(sql).toContain('COUNT(*)::int AS total_count FROM filtered');
    expect(sql).toContain('LIMIT $5 OFFSET $6');
    expect(params).toEqual([
      ['evaluation_failed'],
      ['completed'],
      15,
      30,
      20,
      40,
    ]);

    await repository.listProblemSessions({
      ...base,
      hasTranscriptCorrections: true,
    });
    expect(query.mock.calls[1][0]).toContain('FROM transcript_corrections tc');
  });

  it('a page past the end keeps the total and drops the NULL padding row', async () => {
    query.mockResolvedValue({ rows: [{ id: null, total_count: 230 }] });
    await expect(
      repository.listProblemSessions({
        statuses: ['completed'],
        completedStatuses: ['completed'],
        integrityGraceMinutes: 15,
        lookbackDays: 30,
        limit: 20,
        offset: 240,
        hasTranscriptCorrections: false,
      }),
    ).resolves.toEqual({ rows: [], total: 230 });
  });

  it('re-arms a rich-media job and inserts a missing one idempotently', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await repository.requeueRichMediaJob(client as never, 's1');
    expect(client.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'pending', attempt_count = 0"),
      ['s1'],
    );
    await repository.enqueueRichMediaJob(client as never, 's1', 3);
    const [sql, params] = client.query.mock.calls[1] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO rich_media_jobs');
    expect(sql).toContain('ON CONFLICT (session_id) DO NOTHING');
    expect(params).toEqual(['s1', 3]);
  });

  it('locks the rich-media job row for update', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await expect(
      repository.lockRichMediaJob(client as never, 's1'),
    ).resolves.toBeNull();
    expect(client.query.mock.calls[0][0]).toContain('FOR UPDATE');
  });

  it('reads status with the recorded question count', async () => {
    query.mockResolvedValue({
      rows: [{ status: 'completed', questions: '4' }],
    });
    await expect(repository.findStatusWithQuestionCount('s1')).resolves.toEqual(
      { status: 'completed', questions: '4' },
    );
    expect(query.mock.calls[0][1]).toEqual(['s1']);
  });
});

describe('OpsStatusRepository', () => {
  const query = jest.fn();
  const repository = new OpsStatusRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('computes heartbeat age in PostgreSQL for the named workers', async () => {
    query.mockResolvedValue({ rows: [{ worker_name: 'w' }] });
    await expect(
      repository.findWorkerHeartbeats(['rich-media-worker']),
    ).resolves.toEqual([{ worker_name: 'w' }]);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('FROM worker_heartbeats');
    expect(sql).toContain('NOW() - last_seen_at');
    expect(params).toEqual([['rich-media-worker']]);
  });

  it('counts rich-media jobs per status', async () => {
    query.mockResolvedValue({ rows: [{ status: 'ready', count: '2' }] });
    await expect(repository.countRichMediaJobsByStatus()).resolves.toEqual([
      { status: 'ready', count: '2' },
    ]);
    expect(query.mock.calls[0][0]).toContain('GROUP BY status');
  });

  it('counts the 24h evaluation pipeline with the integrity grace period', async () => {
    query.mockResolvedValue({ rows: [{ evaluating: '1' }] });
    await repository.pipelineCounts24h(15);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("INTERVAL '24 hours'");
    expect(params).toEqual([15]);
  });
});
