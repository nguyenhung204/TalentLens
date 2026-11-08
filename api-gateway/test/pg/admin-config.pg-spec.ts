import { AdminAuditService } from '../../src/admin-ops/admin-audit.service';
import { UpdateRateLimitUseCase } from '../../src/admin-config/application/update-rate-limit.use-case';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { RateLimitConfigRepository } from '../../src/database/repositories/rate-limit-config.repository';
import { RetentionRepository } from '../../src/database/repositories/retention.repository';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

/** Rate limit edits and retention run records (job 005 P6) on real PostgreSQL. */
describe('admin config SQL (job 005 P6)', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let configs: RateLimitConfigRepository;
  let update: UpdateRateLimitUseCase;
  let reload: jest.Mock;
  let adminId: string;
  /** rate_limit_config is schema-seeded reference data: restore the catch-all. */
  let catchAll: { id: string; max_requests: number; window_seconds: number };

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    configs = new RateLimitConfigRepository(ctx.db);
    reload = jest.fn().mockResolvedValue(undefined);
    update = new UpdateRateLimitUseCase(
      ctx.tx,
      configs,
      new AdminAuditService(new AuditLogRepository(ctx.db)),
      { loadConfigs: reload } as never,
    );
    const row = await ctx.db.query<typeof catchAll>(
      `SELECT id, max_requests, window_seconds FROM rate_limit_config
        WHERE endpoint_pattern = '/*' AND http_method IS NULL`,
    );
    catchAll = row.rows[0];
    const admin = await ctx.db.query<{ id: string }>(
      `SELECT id FROM users WHERE email = 'admin@example.com'`,
    );
    adminId = admin.rows[0].id;
  });
  afterEach(async () => {
    if (!catchAll) return;
    await ctx.db.query(
      `UPDATE rate_limit_config
          SET max_requests = $2, window_seconds = $3, exempt = FALSE
        WHERE id = $1`,
      [catchAll.id, catchAll.max_requests, catchAll.window_seconds],
    );
  });

  it('rejects unsafe catch-all limits and keeps the row (AC6.1)', async () => {
    for (const patch of [
      { maxRequests: 30, windowSeconds: 60 },
      { exempt: true },
      { maxRequests: 0 },
      { windowSeconds: 86_401 },
    ]) {
      await expect(
        update.execute(adminId, catchAll.id, patch),
      ).rejects.toMatchObject({ response: { code: 'INVALID_LIMIT' } });
    }
    expect(await configs.findById(catchAll.id)).toMatchObject({
      max_requests: catchAll.max_requests,
      exempt: false,
    });
    expect(await count(ctx.db, 'audit_logs')).toBe(0);
  });

  it('updates the row with exactly one audit holding before/after (AC6.1)', async () => {
    const item = await update.execute(adminId, catchAll.id, {
      maxRequests: 1200,
      windowSeconds: 60,
    });
    expect(item).toMatchObject({ maxRequests: 1200, windowSeconds: 60 });
    expect(await configs.findById(catchAll.id)).toMatchObject({
      max_requests: 1200,
      window_seconds: 60,
    });
    const audit = await ctx.db.query<{
      entity_id: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT entity_id, payload FROM audit_logs WHERE action = 'rate_limit.update'`,
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].entity_id).toBe(catchAll.id);
    expect(audit.rows[0].payload).toMatchObject({
      before: { maxRequests: catchAll.max_requests, windowSeconds: 60 },
      after: { maxRequests: 1200, windowSeconds: 60, exempt: false },
      endpointPattern: '/*',
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  describe('retention run record (AC6.4)', () => {
    let retention: RetentionRepository;
    beforeEach(() => {
      retention = new RetentionRepository(ctx.db);
    });

    it('has no last run before the first purge', async () => {
      expect(await retention.findLastRun('media_purge')).toBeNull();
    });

    it('upserts one row per job: running → succeeded → running → failed', async () => {
      await retention.recordRunStart('media_purge', 'gw-1');
      expect(await retention.findLastRun('media_purge')).toMatchObject({
        status: 'running',
        host: 'gw-1',
        finished_at: null,
      });
      await retention.recordRunFinish('media_purge', {
        status: 'succeeded',
        summary: { scanned: 2, removed: 1 },
      });
      expect(await retention.findLastRun('media_purge')).toMatchObject({
        status: 'succeeded',
        summary: { scanned: 2, removed: 1 },
        error: null,
      });
      await retention.recordRunStart('media_purge', 'gw-2');
      await retention.recordRunFinish('media_purge', {
        status: 'failed',
        error: 'boom',
      });
      const last = await retention.findLastRun('media_purge');
      expect(last).toMatchObject({
        status: 'failed',
        error: 'boom',
        host: 'gw-2',
      });
      expect(last?.finished_at).not.toBeNull();
      expect(await count(ctx.db, 'maintenance_job_runs')).toBe(1);
    });

    it('counts the expired backlog with the purge predicate, capped at cap+1', async () => {
      const user = await fx.user('cand@x.dev');
      const jd = await fx.jobDescription(user.id);
      const session = await fx.session(user.id, jd, 'completed');
      // (session_id, minio_path) is unique: one object path per row.
      for (const [i, age] of [100, 100, 100, 5].entries()) {
        await ctx.db.query(
          `INSERT INTO interview_media (session_id, media_type, minio_path, created_at)
           VALUES ($1, 'audio', $3, NOW() - ($2 || ' days')::interval)`,
          [session, age, `s3://interview-platform/x-${i}`],
        );
      }
      expect(await retention.countExpiredCapped(90, 10_000)).toBe(3);
      expect(await retention.countExpiredCapped(90, 2)).toBe(3);
      expect(await retention.countExpiredCapped(1, 10_000)).toBe(4);
    });
  });
});
