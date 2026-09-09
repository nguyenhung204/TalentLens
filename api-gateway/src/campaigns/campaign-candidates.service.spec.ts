import { GoneException } from '@nestjs/common';
import { CampaignCandidatesService } from './campaign-candidates.service';

describe('CampaignCandidatesService.addCandidate', () => {
  it('rejects an expired campaign before opening a write transaction', async () => {
    const db = { getClient: jest.fn() };
    const campaignRepo = {
      findScopedOrFail: jest.fn().mockResolvedValue({
        id: 'campaign-1',
        organization_id: 'org-1',
        expires_at: new Date(Date.now() - 1_000),
      }),
    };
    const service = new CampaignCandidatesService(
      db as any,
      campaignRepo as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.addCandidate('user-1', 'campaign-1', {
        email: 'candidate@example.com',
        full_name: 'Candidate',
      }),
    ).rejects.toBeInstanceOf(GoneException);
    expect(db.getClient).not.toHaveBeenCalled();
  });

  it('rolls back when the campaign expires at the database write boundary', async () => {
    const client = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'candidate-1' }] })
        .mockResolvedValueOnce({ rows: [] }) // guarded association insert
        .mockResolvedValueOnce({ rows: [] }), // ROLLBACK
      release: jest.fn(),
    };
    const db = { getClient: jest.fn().mockResolvedValue(client) };
    const campaignRepo = {
      findScopedOrFail: jest.fn().mockResolvedValue({
        id: 'campaign-1',
        organization_id: 'org-1',
        expires_at: new Date(Date.now() + 60_000),
      }),
    };
    const service = new CampaignCandidatesService(
      db as any,
      campaignRepo as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.addCandidate('user-1', 'campaign-1', {
        email: 'candidate@example.com',
        full_name: 'Candidate',
      }),
    ).rejects.toBeInstanceOf(GoneException);

    expect(String(client.query.mock.calls[2][0])).toContain(
      'expires_at > clock_timestamp()',
    );
    expect(client.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    expect(client.query).not.toHaveBeenCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });
});
