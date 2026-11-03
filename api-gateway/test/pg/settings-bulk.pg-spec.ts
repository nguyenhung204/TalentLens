import Redis from 'ioredis';
import { AdminAuditService } from '../../src/admin-ops/admin-audit.service';
import { AppSettingRepository } from '../../src/database/repositories/app-setting.repository';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { SettingsService } from '../../src/settings/settings.service';
import { BadRequestException } from '@nestjs/common';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

const HIGH = 'stream.flow.high_watermark'; // number 0.50..0.95
const LOW = 'stream.flow.low_watermark'; // number 0.10..0.80

describe('SettingsService.bulkUpdate on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let admin: { id: string };
  let cache: Map<string, string>;
  let redis: Redis;
  let repo: AppSettingRepository;
  let service: SettingsService;
  let original: Array<{ key: string; value: string }>;

  const value = async (key: string) =>
    (
      await ctx.db.query<{ value: string }>(
        `SELECT value FROM platform_settings WHERE key = $1`,
        [key],
      )
    ).rows[0].value;

  const build = (appSettings: AppSettingRepository, audit: AdminAuditService) =>
    new SettingsService(appSettings, ctx.tx, redis, audit);

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
    original = (
      await ctx.db.query<{ key: string; value: string }>(
        `SELECT key, value FROM platform_settings`,
      )
    ).rows;
  });
  afterAll(async () => ctx.close());

  beforeEach(async () => {
    await resetDatabase(ctx.db);
    admin = await fx.user('root@pgtest.dev', ['admin']);
    cache = new Map();
    redis = {
      get: jest.fn(async (k: string) => cache.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => {
        cache.set(k, v);
        return 'OK';
      }),
      del: jest.fn(async (k: string) => (cache.delete(k) ? 1 : 0)),
    } as unknown as Redis;
    repo = new AppSettingRepository(ctx.db);
    service = build(
      repo,
      new AdminAuditService(new AuditLogRepository(ctx.db)),
    );
  });

  afterEach(async () => {
    await ctx.db.query(`UPDATE platform_settings SET updated_by = NULL`);
    for (const { key, value: v } of original) {
      await ctx.db.query(
        `UPDATE platform_settings SET value = $1 WHERE key = $2 AND value <> $1`,
        [v, key],
      );
    }
  });

  it('writes every key and ONE audit row with before/after in the same transaction', async () => {
    const before = { high: await value(HIGH), low: await value(LOW) };

    await service.bulkUpdate(
      [
        { key: HIGH, value: '0.90' },
        { key: LOW, value: '0.40' },
      ],
      admin.id,
    );

    expect(await value(HIGH)).toBe('0.90');
    expect(await value(LOW)).toBe('0.40');
    const audit = await ctx.db.query<{
      action: string;
      actor_user_id: string;
      payload: {
        changes: Array<{ key: string; before: string; after: string }>;
      };
    }>(`SELECT action, actor_user_id, payload FROM audit_logs`);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].action).toBe('settings.bulk_update');
    expect(audit.rows[0].actor_user_id).toBe(admin.id);
    expect(audit.rows[0].payload.changes).toEqual(
      expect.arrayContaining([
        { key: HIGH, before: before.high, after: '0.90' },
        { key: LOW, before: before.low, after: '0.40' },
      ]),
    );
    const updatedBy = await ctx.db.query<{ updated_by: string }>(
      `SELECT updated_by FROM platform_settings WHERE key = ANY($1)`,
      [[HIGH, LOW]],
    );
    expect(updatedBy.rows.every((r) => r.updated_by === admin.id)).toBe(true);
  });

  it('rolls every setting back when a later write in the transaction fails', async () => {
    const before = { high: await value(HIGH), low: await value(LOW) };
    const failing = new AppSettingRepository(ctx.db);
    const original2 = failing.updateValueInTransaction.bind(failing);
    let calls = 0;
    jest
      .spyOn(failing, 'updateValueInTransaction')
      .mockImplementation(async (client, key, v, by) => {
        calls += 1;
        if (calls === 2) throw new Error('second write failed');
        await original2(client, key, v, by);
      });
    const svc = build(
      failing,
      new AdminAuditService(new AuditLogRepository(ctx.db)),
    );

    await expect(
      svc.bulkUpdate(
        [
          { key: HIGH, value: '0.90' },
          { key: LOW, value: '0.40' },
        ],
        admin.id,
      ),
    ).rejects.toThrow('second write failed');

    expect(await value(HIGH)).toBe(before.high);
    expect(await value(LOW)).toBe(before.low);
    expect(await count(ctx.db, 'audit_logs')).toBe(0);
  });

  it('rolls the setting writes back when the audit insert fails', async () => {
    const before = { high: await value(HIGH), low: await value(LOW) };
    const audit = new AdminAuditService(new AuditLogRepository(ctx.db));
    jest.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit down'));
    const svc = build(repo, audit);

    await expect(
      svc.bulkUpdate(
        [
          { key: HIGH, value: '0.90' },
          { key: LOW, value: '0.40' },
        ],
        admin.id,
      ),
    ).rejects.toThrow('audit down');

    expect(await value(HIGH)).toBe(before.high);
    expect(await value(LOW)).toBe(before.low);
  });

  it('an invalid value is rejected before any write', async () => {
    const before = await value(LOW);
    await expect(
      service.bulkUpdate(
        [
          { key: HIGH, value: '0.90' },
          { key: LOW, value: '9.99' }, // above max 0.80
        ],
        admin.id,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await value(LOW)).toBe(before);
    expect(await count(ctx.db, 'audit_logs')).toBe(0);
  });

  it('unknown keys are ignored and no-op changes write no audit row', async () => {
    const current = await value(HIGH);
    await service.bulkUpdate(
      [
        { key: HIGH, value: current },
        { key: 'does.not.exist', value: '1' },
      ],
      admin.id,
    );
    expect(await count(ctx.db, 'audit_logs')).toBe(0);
    expect(await value(HIGH)).toBe(current);
  });

  it('update() persists a single key and returns the stored row', async () => {
    const updated = await service.update(HIGH, '0.85', admin.id);
    expect(updated.value).toBe('0.85');
    expect(await value(HIGH)).toBe('0.85');
  });
});
