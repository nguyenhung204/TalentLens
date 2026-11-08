import type { PoolClient } from 'pg';
import { BulkAudienceRepository } from './bulk-audience.repository';

function client(ok: boolean) {
  const query = jest
    .fn()
    .mockResolvedValueOnce({ rows: [{ id: 'inv-1' }] })
    .mockResolvedValueOnce({ rows: ok ? [{ ok: true }] : [] });
  return { query } as unknown as PoolClient & { query: jest.Mock };
}

describe('BulkAudienceRepository.isSendable', () => {
  const repo = new BulkAudienceRepository({} as never);
  const now = new Date('2026-11-08T00:00:00Z');

  it('locks the invite row FOR UPDATE before checking, in its own statement', async () => {
    const c = client(true);
    await expect(repo.isSendable(c, 'inv-1', now, 'not_mailed')).resolves.toBe(
      true,
    );
    const [lockSql, lockValues] = c.query.mock.calls[0];
    expect(lockSql).toMatch(/FROM invites WHERE id = \$1 FOR UPDATE/);
    expect(lockValues).toEqual(['inv-1']);
    expect(c.query.mock.calls[1][1]).toEqual(['inv-1', now]);
  });

  it('not_mailed re-checks that no successful delivery exists', async () => {
    const c = client(false);
    await expect(repo.isSendable(c, 'inv-1', now, 'not_mailed')).resolves.toBe(
      false,
    );
    const sql = c.query.mock.calls[1][0] as string;
    expect(sql).toMatch(
      /AND NOT EXISTS \(\s*SELECT 1 FROM email_deliveries md/,
    );
  });

  it('each scope adds its own predicate; all adds none', async () => {
    const sqlFor = async (scope: 'all' | 'mailed' | 'expiring') => {
      const c = client(true);
      await repo.isSendable(c, 'inv-1', now, scope);
      return c.query.mock.calls[1][0] as string;
    };
    expect(await sqlFor('mailed')).toMatch(
      /AND EXISTS \(\s*SELECT 1 FROM email_deliveries/,
    );
    expect(await sqlFor('expiring')).toMatch(/INTERVAL '48 hours'/);
    const all = await sqlFor('all');
    expect(all).not.toMatch(/email_deliveries/);
    expect(all).not.toMatch(/48 hours/);
  });
});
