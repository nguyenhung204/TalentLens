import { CandidateRepository } from './candidate.repository';
import { DatabaseService } from '../database.service';

describe('CandidateRepository campaign guards', () => {
  const query = jest.fn();
  const repository = new CandidateRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('guards the roster attach on the campaign not being expired', async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] });

    const attached = await repository.attachToCampaignIfActive(
      { query: clientQuery } as any,
      'campaign-1',
      'candidate-1',
    );

    expect(attached).toBeNull();
    const [sql, values] = clientQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('expires_at > clock_timestamp()');
    expect(values).toEqual(['campaign-1', 'candidate-1']);
  });

  it('pages the roster with limit and offset as $2/$3', async () => {
    query.mockResolvedValue({ rows: [{ candidate_id: 'c-1' }] });

    const rows = await repository.listRoster('campaign-1', 500, 0);

    expect(rows).toEqual([{ candidate_id: 'c-1' }]);
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('LIMIT $2 OFFSET $3');
    expect(values).toEqual(['campaign-1', 500, 0]);
  });
});
