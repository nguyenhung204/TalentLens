import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../src/database/database.service';
import { TransactionManager } from '../../src/database/transaction.manager';

/**
 * Real-PostgreSQL harness for repository / transaction tests.
 *
 * Safety: this file refuses to run against anything but the throwaway
 * container started by `npm run pg:up` (127.0.0.1:55432, database name ending
 * in `_test`). The dev database (`interview-postgres`, port 5432) can never be
 * reached from here.
 */
export const PG_TEST_PORT = Number(process.env.PG_TEST_PORT ?? 55432);
export const DEFAULT_PG_TEST_URL = `postgres://test:test@127.0.0.1:${PG_TEST_PORT}/interview_test`;

export function resolvePgTestUrl(raw?: string): string {
  const url = new URL(
    raw ?? process.env.PG_TEST_DATABASE_URL ?? DEFAULT_PG_TEST_URL,
  );
  const dbName = url.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error(`pg-test refuses non-local host "${url.hostname}"`);
  }
  if (Number(url.port) !== PG_TEST_PORT) {
    throw new Error(
      `pg-test refuses port "${url.port}" (only ${PG_TEST_PORT} is allowed)`,
    );
  }
  if (!dbName.endsWith('_test')) {
    throw new Error(`pg-test refuses database "${dbName}" (must end in _test)`);
  }
  return url.toString();
}

export interface PgContext {
  db: DatabaseService;
  tx: TransactionManager;
  config: ConfigService;
  close(): Promise<void>;
}

/** Tables holding schema-seeded reference data: never truncated. */
const KEEP_TABLES = new Set([
  'platform_settings',
  'rate_limit_config',
  'mail_designs',
  'mail_design_versions',
  'system_mail_templates',
  'users',
]);
const SEED_ADMIN_EMAIL = 'admin@example.com';

export async function createPgContext(): Promise<PgContext> {
  const connectionString = resolvePgTestUrl();
  const values: Record<string, string> = {
    DATABASE_URL: connectionString,
    DATABASE_POOL_MAX: '10',
    // Tests that hold a transaction open on purpose must not be killed.
    DATABASE_STATEMENT_TIMEOUT_MS: '20000',
    DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: '20000',
  };
  const config = {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
  const db = new DatabaseService(config);

  const current = await db.query<{ db: string; port: string }>(
    `SELECT current_database() AS db, inet_server_port()::text AS port`,
  );
  if (!current.rows[0].db.endsWith('_test')) {
    await db.onApplicationShutdown();
    throw new Error(
      `pg-test connected to non-test database ${current.rows[0].db}`,
    );
  }

  return {
    db,
    tx: new TransactionManager(db),
    config,
    close: () => db.onApplicationShutdown(),
  };
}

/** Empty every transactional table; keeps schema-seeded reference data. */
export async function resetDatabase(db: DatabaseService): Promise<void> {
  const tables = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const names = tables.rows
    .map((r) => r.table_name)
    .filter((name) => !KEEP_TABLES.has(name) && name !== 'schema_migrations')
    .map((name) => `"${name}"`);
  if (names.length > 0) {
    await db.query(`TRUNCATE ${names.join(', ')} RESTART IDENTITY`);
  }
  await db.query(`DELETE FROM users WHERE email <> $1`, [SEED_ADMIN_EMAIL]);
}

export async function count(
  db: DatabaseService,
  table: string,
  where = 'TRUE',
  values: unknown[] = [],
): Promise<number> {
  const result = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM ${table} WHERE ${where}`,
    values,
  );
  return Number(result.rows[0].n);
}

/** Minimal row factories (raw SQL on purpose: independent of repositories). */
export class Fixtures {
  private seq = 0;

  constructor(private readonly db: DatabaseService) {}

  private next(): number {
    this.seq += 1;
    return this.seq;
  }

  async user(
    email = `user${this.next()}@pgtest.dev`,
    roles: string[] = ['candidate'],
  ): Promise<{ id: string; email: string }> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, roles) VALUES ($1, 'x', $2) RETURNING id`,
      [email, roles],
    );
    return { id: r.rows[0].id, email };
  }

  async org(ownerId: string): Promise<string> {
    const n = this.next();
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Org ${n}`, `org-${n}`],
    );
    await this.db.query(
      `INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [r.rows[0].id, ownerId],
    );
    return r.rows[0].id;
  }

  async jobDescription(userId: string): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO job_descriptions (user_id, title, description_text)
       VALUES ($1, 'Engineer', 'Build things') RETURNING id`,
      [userId],
    );
    return r.rows[0].id;
  }

  async campaign(
    orgId: string,
    createdBy: string,
    jdId: string | null,
    overrides: { status?: string } = {},
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO campaigns (organization_id, title, status, created_by, job_description_id)
       VALUES ($1, 'Campaign', $2, $3, $4) RETURNING id`,
      [orgId, overrides.status ?? 'published', createdBy, jdId],
    );
    return r.rows[0].id;
  }

  async candidate(orgId: string, email: string): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO candidates (organization_id, email, full_name)
       VALUES ($1, $2, 'Candidate') RETURNING id`,
      [orgId, email],
    );
    return r.rows[0].id;
  }

  async campaignCandidate(
    campaignId: string,
    candidateId: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO campaign_candidates (campaign_id, candidate_id) VALUES ($1, $2)`,
      [campaignId, candidateId],
    );
  }

  async invite(
    campaignId: string,
    candidateId: string,
    token: string,
    expiresInSeconds = 3600,
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO invites (campaign_id, candidate_id, token, expires_at)
       VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 second')) RETURNING id`,
      [campaignId, candidateId, token, expiresInSeconds],
    );
    return r.rows[0].id;
  }

  async session(
    userId: string,
    jdId: string,
    status = 'created',
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO interview_sessions (user_id, job_description_id, status)
       VALUES ($1, $2, $3) RETURNING id`,
      [userId, jdId, status],
    );
    return r.rows[0].id;
  }

  async outboxEvent(
    overrides: Partial<{
      eventType: string;
      topic: string;
      status: string;
      retryCount: number;
      nextAttemptInSeconds: number;
      leaseToken: string | null;
    }> = {},
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO outbox_events
         (aggregate_type, aggregate_id, event_type, topic, payload, status,
          retry_count, next_attempt_at, lease_token)
       VALUES ('session', gen_random_uuid(), $1, $2, '{"k":1}'::jsonb, $3, $4,
               NOW() + ($5 * INTERVAL '1 second'), $6)
       RETURNING id`,
      [
        overrides.eventType ?? 'session.created',
        overrides.topic ?? 'session.created',
        overrides.status ?? 'pending',
        overrides.retryCount ?? 0,
        overrides.nextAttemptInSeconds ?? -10,
        overrides.leaseToken ?? null,
      ],
    );
    return r.rows[0].id;
  }
}
