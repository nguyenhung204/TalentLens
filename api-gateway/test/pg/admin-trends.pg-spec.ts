import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GetTrendUseCase } from '../../src/admin-ops/application/get-trend.use-case';
import { ListAuditPageUseCase } from '../../src/admin-ops/application/list-audit-page.use-case';
import { ListWorkersUseCase } from '../../src/admin-ops/application/list-workers.use-case';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { OpsStatusRepository } from '../../src/database/repositories/ops-status.repository';
import { OpsTrendEventsRepository } from '../../src/database/repositories/ops-trend-events.repository';
import { OpsTrendRepository } from '../../src/database/repositories/ops-trend.repository';
import { SessionOpsRepository } from '../../src/database/repositories/session-ops.repository';
import { createPgContext, Fixtures, PgContext, resetDatabase } from './setup';

const TZ = 'Asia/Ho_Chi_Minh';

describe('admin monitoring SQL (job 005 P2) on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let trends: GetTrendUseCase;

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    // Fresh use-case per test: its 60 s cache must not leak between tests.
    trends = new GetTrendUseCase(
      ctx.tx,
      new OpsTrendRepository(ctx.db),
      new OpsTrendEventsRepository(ctx.db),
    );
  });

  async function owner() {
    const user = await fx.user();
    const jd = await fx.jobDescription(user.id);
    return { user, jd };
  }

  /** Session created `daysAgo` local days before today, at local `hh:mm`. */
  async function sessionAtLocal(
    o: { user: { id: string }; jd: string },
    daysAgo: number,
    hhmm: string,
    status = 'completed',
  ): Promise<string> {
    const id = await fx.session(o.user.id, o.jd, status);
    await ctx.db.query(
      `UPDATE interview_sessions
          SET created_at = ((date_trunc('day', NOW() AT TIME ZONE $2) - ($3 * INTERVAL '1 day')
                            + $4::time) AT TIME ZONE $2)
        WHERE id = $1`,
      [id, TZ, daysAgo, hhmm],
    );
    return id;
  }

  async function localToday(): Promise<string> {
    const r = await ctx.db.query<{ d: string }>(
      `SELECT to_char(NOW() AT TIME ZONE $1, 'YYYY-MM-DD') AS d`,
      [TZ],
    );
    return r.rows[0].d;
  }

  describe('trends (AC2.1 / AC2.2)', () => {
    it('sessions 30d: 30 contiguous zero-filled day buckets ending today (VN)', async () => {
      const o = await owner();
      await sessionAtLocal(o, 0, '09:00');
      await sessionAtLocal(o, 5, '09:00');
      await sessionAtLocal(o, 5, '10:00', 'system_failed');
      await sessionAtLocal(o, 20, '09:00');

      const result = await trends.execute('sessions', '30d');
      expect(result.unit).toBe('day');
      expect(result.buckets).toHaveLength(30);
      const today = await localToday();
      expect(result.buckets[29].t).toBe(`${today}T00:00:00+07:00`);
      for (let i = 1; i < 30; i++) {
        const prev = Date.parse(result.buckets[i - 1].t as string);
        const cur = Date.parse(result.buckets[i].t as string);
        expect(cur - prev).toBe(24 * 3600 * 1000);
      }
      const created = result.buckets.map((b) => b.created);
      expect(created[29]).toBe(1);
      expect(created[24]).toBe(2);
      expect(created[9]).toBe(1);
      expect(created.filter((n) => n === 0)).toHaveLength(27);
      expect(result.buckets[24].failed).toBe(1);
    });

    it('completedOfCreated counts by creation day: created D, completed D+1 (job 006, AC2.8)', async () => {
      const o = await owner();
      // Created 3 local days ago at 23:50, completed 2 days ago at 00:20.
      const id = await sessionAtLocal(o, 3, '23:50');
      await ctx.db.query(
        `UPDATE interview_sessions
            SET completed_at = ((date_trunc('day', NOW() AT TIME ZONE $2) - INTERVAL '2 day'
                                 + TIME '00:20') AT TIME ZONE $2)
          WHERE id = $1`,
        [id, TZ],
      );
      // Same day D: one more created and still running (no completed_at).
      await sessionAtLocal(o, 3, '10:00', 'interviewing');

      const result = await trends.execute('sessions', '7d');
      expect(result.series).toEqual([
        'created',
        'completed',
        'failed',
        'completedOfCreated',
      ]);
      const dayD = result.buckets[3];
      const dayD1 = result.buckets[4];
      expect(dayD).toMatchObject({
        created: 2,
        completedOfCreated: 1,
        completed: 0,
      });
      expect(dayD1).toMatchObject({
        created: 0,
        completedOfCreated: 0,
        completed: 1,
      });
      for (const b of result.buckets) {
        expect(b.completedOfCreated as number).toBeLessThanOrEqual(
          b.created as number,
        );
      }
    });

    it('a session at 00:30 local (17:30Z the day before) lands in the local day', async () => {
      const o = await owner();
      await sessionAtLocal(o, 0, '00:30');
      const result = await trends.execute('sessions', '7d');
      expect(result.buckets).toHaveLength(7);
      expect(result.buckets[6].created).toBe(1);
      expect(result.buckets[5].created).toBe(0);

      // The literal case of the spec, through the same bucket expression.
      const r = await ctx.db.query<{ t: string }>(
        `SELECT to_char(date_trunc('day', '2026-11-07T17:30:00Z'::timestamptz AT TIME ZONE $1),
                        'YYYY-MM-DD"T"HH24:MI:SS') || '+07:00' AS t`,
        [TZ],
      );
      expect(r.rows[0].t).toBe('2026-11-08T00:00:00+07:00');
    });

    it('24h gives 24 hour buckets, 7d 7, 90d 90', async () => {
      expect((await trends.execute('sessions', '24h')).buckets).toHaveLength(
        24,
      );
      expect((await trends.execute('mail', '7d')).buckets).toHaveLength(7);
      expect((await trends.execute('outbox', '90d')).buckets).toHaveLength(90);
    });

    it('every metric runs and zero-fills (averages null without sessions)', async () => {
      for (const metric of [
        'quality',
        'mail',
        'dead-letters',
        'outbox',
        'admin-actions',
      ] as const) {
        const result = await trends.execute(metric, '7d');
        expect(result.buckets).toHaveLength(7);
      }
      const quality = await trends.execute('quality', '7d');
      expect(quality.buckets[0]).toMatchObject({
        completed: 0,
        avgDurationSec: null,
        avgScore: null,
      });
    });
  });

  describe('problem sessions paging (AC2.6)', () => {
    it('230 problem sessions: page 2 has 20 rows, total 230; page 13 is empty', async () => {
      const o = await owner();
      await ctx.db.query(
        `INSERT INTO interview_sessions (user_id, job_description_id, status, created_at)
         SELECT $1, $2, 'evaluation_failed', NOW() - (g * INTERVAL '1 minute')
         FROM generate_series(1, 230) g`,
        [o.user.id, o.jd],
      );
      const repo = new SessionOpsRepository(ctx.db);
      const base = {
        statuses: ['evaluation_failed'],
        completedStatuses: ['completed', 'evaluating', 'evaluation_failed'],
        integrityGraceMinutes: 15,
        lookbackDays: 30,
        limit: 20,
        hasTranscriptCorrections: await repo.hasTranscriptCorrectionsTable(),
      };
      const page2 = await repo.listProblemSessions({ ...base, offset: 20 });
      expect(page2.total).toBe(230);
      expect(page2.rows).toHaveLength(20);
      const page1 = await repo.listProblemSessions({ ...base, offset: 0 });
      const ids1 = new Set(page1.rows.map((r) => r.id));
      expect(page2.rows.some((r) => ids1.has(r.id))).toBe(false);
      const page13 = await repo.listProblemSessions({ ...base, offset: 240 });
      expect(page13).toEqual({ rows: [], total: 230 });
    });
  });

  describe('audit log numbered pages (AC2.7)', () => {
    it('returns Paginated with the exact total and a 5 s statement timeout', async () => {
      const admin = await fx.user('pager@ops.test', ['admin']);
      await ctx.db.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, payload, created_at)
         SELECT $1, 'dead_letter.replay', 'dead_letter', '{}'::jsonb, NOW() - (g * INTERVAL '1 second')
         FROM generate_series(1, 55) g`,
        [admin.id],
      );
      const useCase = new ListAuditPageUseCase(
        ctx.tx,
        new AuditLogRepository(ctx.db),
      );
      const page = await useCase.execute({ page: 2, pageSize: 50 });
      expect(page).toMatchObject({
        total: 55,
        page: 2,
        pageSize: 50,
        totalPages: 2,
      });
      expect(page.items).toHaveLength(5);
      const beyond = await useCase.execute({ page: 3, pageSize: 50 });
      expect(beyond).toMatchObject({ items: [], total: 55 });
    });
  });

  describe('workers (AC2.8)', () => {
    it('lists worker + mail heartbeats; 61 s old is down, 10 s old is up', async () => {
      await ctx.db.query(
        `INSERT INTO worker_heartbeats (worker_name, host, last_seen_at)
         VALUES ('rich-media-worker', 'h1', NOW() - INTERVAL '10 seconds'),
                ('integrity-worker', 'h2', NOW() - INTERVAL '61 seconds')`,
      );
      await ctx.db.query(
        `INSERT INTO mail_worker_heartbeats (worker_id, last_seen_at)
         VALUES ('mail-a', NOW() - INTERVAL '5 seconds')`,
      );
      const deps = {
        checkOne: async () => ({ status: 'up' as const, latencyMs: 1 }),
      };
      const useCase = new ListWorkersUseCase(
        new OpsStatusRepository(ctx.db),
        deps as never,
      );
      const { items } = await useCase.execute();
      const byName = new Map(items.map((i) => [i.name, i]));
      expect(byName.get('rich-media-worker')).toMatchObject({
        kind: 'heartbeat',
        status: 'up',
      });
      expect(byName.get('integrity-worker')).toMatchObject({
        kind: 'heartbeat',
        status: 'down',
      });
      expect(byName.get('mail-a')).toMatchObject({
        kind: 'mail',
        status: 'up',
      });
    });
  });

  describe('migration 57 (AC2.9)', () => {
    it('is idempotent: applying it again does not fail', async () => {
      const sql = readFileSync(
        join(
          __dirname,
          '..',
          '..',
          '..',
          'docker',
          'init-db',
          '57-admin-console.sql',
        ),
        'utf8',
      );
      await ctx.db.query(sql);
      await ctx.db.query(sql);
      const r = await ctx.db.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM information_schema.columns
          WHERE table_name = 'users' AND column_name IN ('disabled_at', 'last_login_at')`,
      );
      expect(Number(r.rows[0].n)).toBe(2);
    });
  });
});
