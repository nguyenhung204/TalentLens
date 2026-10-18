import { SessionRepository } from './session.repository';
import { DatabaseService } from '../database.service';

describe('SessionRepository workflow-start transitions', () => {
  const query = jest.fn();
  const repository = new SessionRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [] });
  });

  it('confirms interviewing only from starting', async () => {
    await repository.confirmInterviewStarted('session-1', 'user-1');

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'interviewing'");
    expect(sql).toContain("AND status = 'starting'");
    expect(values).toEqual(['session-1', 'user-1']);
  });

  it('reserves a start only from created or system_failed', async () => {
    await repository.beginInterviewStart('session-1', 'user-1');

    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toContain("SET status = 'starting'");
    expect(sql).toContain("status IN ('created', 'system_failed')");
  });

  it('limits reconciliation to the pending starting set', async () => {
    await repository.findStartingForWorkflowRecovery(25);

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("WHERE status = 'starting'");
    expect(sql).toContain('LIMIT $1');
    expect(values).toEqual([25]);
  });

  it('derives duration from started_at when the completion event sends 0', async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] });
    await repository.completeWithEvaluation(
      { query: clientQuery } as unknown as Parameters<
        SessionRepository['completeWithEvaluation']
      >[0],
      {
        sessionId: 'session-1',
        overallScore: 7.5,
        durationSeconds: 0,
        summary: {},
        coverageJson: null,
      },
    );

    const [sql, values] = clientQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WHEN $2::int > 0 THEN $2::int');
    expect(sql).toContain(
      'GREATEST(EXTRACT(EPOCH FROM (NOW() - started_at)), 0)::int',
    );
    expect(sql).toContain('completed_at = NOW()');
    expect(values).toEqual([7.5, 0, '{}', 'session-1', null]);
  });
});
