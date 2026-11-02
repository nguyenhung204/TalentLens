import { InviteRepository } from './invite.repository';
import { DatabaseService } from '../database.service';

describe('InviteRepository', () => {
  const query = jest.fn();
  const repository = new InviteRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('keeps an atomic expiration check in the invite insert', async () => {
    query.mockResolvedValue({ rows: [{ token: 'token' }] });

    const created = await repository.createIfPublishedForMember({
      campaignId: 'campaign-1',
      candidateId: 'candidate-1',
      token: 'token',
      expiresAt: '2030-01-01T00:00:00.000Z',
      userId: 'user-1',
      questionsSnapshotJson: '[]',
    });

    expect(created).toEqual({ token: 'token' });
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO invites');
    expect(sql).toContain('(c.expires_at IS NULL OR c.expires_at > NOW())');
    expect(values).toEqual([
      'campaign-1',
      'candidate-1',
      'token',
      '2030-01-01T00:00:00.000Z',
      'user-1',
      '[]',
    ]);
  });

  it('locks invite, candidate and roster rows when claiming', async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] });

    const row = await repository.lockForClaim(
      { query: clientQuery } as any,
      'tok',
    );

    expect(row).toBeNull();
    expect(String(clientQuery.mock.calls[0][0])).toContain(
      'FOR UPDATE OF i, candidate, cc',
    );
  });
});
