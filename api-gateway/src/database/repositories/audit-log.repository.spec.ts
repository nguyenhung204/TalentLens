import { DatabaseService } from '../database.service';
import { AuditLogRepository } from './audit-log.repository';

describe('AuditLogRepository.search', () => {
  const query = jest.fn();
  const repository = new AuditLogRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [{ id: 'a1' }] });
  });

  const lastCall = () => query.mock.calls[0] as [string, unknown[]];

  it('binds actor, action, keyset cursor and limit in placeholder order', async () => {
    const rows = await repository.search({
      actorUserId: 'user-1',
      actionPattern: '%login%',
      cursor: { createdAt: '2026-01-01T00:00:00.000000Z', id: 'cur-1' },
      limit: 26,
    } as never);
    const [sql, values] = lastCall();

    expect(rows).toEqual([{ id: 'a1' }]);
    expect(sql).toContain('a.actor_user_id = $1::uuid');
    expect(sql).toContain('a.action ILIKE $2');
    expect(sql).toContain('(a.created_at, a.id) < ($3::timestamptz, $4::uuid)');
    expect(sql).toContain('ORDER BY a.created_at DESC, a.id DESC');
    expect(sql).toContain('LIMIT $5');
    expect(values).toEqual([
      'user-1',
      '%login%',
      '2026-01-01T00:00:00.000000Z',
      'cur-1',
      26,
    ]);
  });

  it('uses the actor e-mail pattern only when no actor id is given', async () => {
    await repository.search({
      actorEmailPattern: '%@acme.com%',
      limit: 10,
    } as never);
    const [sql, values] = lastCall();
    expect(sql).toContain('u.email ILIKE $1');
    expect(sql).not.toContain('actor_user_id = $');
    expect(values).toEqual(['%@acme.com%', 10]);
  });

  it('adds entity and time-range filters and omits WHERE when unfiltered', async () => {
    await repository.search({
      entityType: 'campaign',
      entityId: 'e-1',
      from: '2026-01-01',
      to: '2026-02-01',
      limit: 5,
    } as never);
    let [sql, values] = lastCall();
    expect(sql).toContain('a.entity_type = $1');
    expect(sql).toContain('a.entity_id = $2::uuid');
    expect(sql).toContain('a.created_at >= $3::timestamptz');
    expect(sql).toContain('a.created_at < $4::timestamptz');
    expect(sql).toContain('LIMIT $5');
    expect(values).toHaveLength(5);

    query.mockClear();
    await repository.search({ limit: 7 } as never);
    [sql, values] = lastCall();
    expect(sql).not.toContain('WHERE');
    expect(sql).toContain('LIMIT $1');
    expect(values).toEqual([7]);
  });

  it('keeps the highest placeholder equal to the number of values', async () => {
    await repository.search({
      actorUserId: 'u',
      actionPattern: '%a%',
      entityType: 't',
      entityId: 'e',
      from: 'f',
      to: 't',
      cursor: { createdAt: 'c', id: 'i' },
      limit: 1,
    } as never);
    const [sql, values] = lastCall();
    const max = Math.max(
      ...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])),
    );
    expect(max).toBe(values.length);
  });
});
