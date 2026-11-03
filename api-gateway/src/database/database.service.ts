import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { requireConfig } from '../startup-secrets';

/**
 * DatabaseService — singleton PostgreSQL connection pool.
 *
 * Single source of truth for all DB access in the api-gateway. Replace the
 * previous pattern of one Pool per module (10 separate pg.provider.ts files)
 * with one @Global pool shared by every service.
 *
 * Pool size: 20 connections by default, enough headroom for all modules
 * without hitting Postgres `max_connections` with multiple replicas.
 * Override with DATABASE_POOL_MAX env var. Timeouts are configurable with
 * DATABASE_CONNECTION_TIMEOUT_MS, DATABASE_IDLE_TIMEOUT_MS,
 * DATABASE_STATEMENT_TIMEOUT_MS and DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS.
 *
 * Usage in services:
 *   constructor(private readonly db: DatabaseService) {}
 *   await this.db.query('SELECT ...', [param]);
 *   const client = await this.db.getClient(); // for transactions
 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor(private readonly configService: ConfigService) {
    // No fallback: a baked-in URL would carry a well-known password.
    const connectionString = requireConfig(configService, 'DATABASE_URL');

    const intFromEnv = (key: string, fallback: number): number => {
      const parsed = parseInt(configService.get<string>(key) ?? '', 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
    };
    const max = intFromEnv('DATABASE_POOL_MAX', 20) || 20;

    this.pool = new Pool({
      connectionString,
      max,
      // Fail fast instead of queueing forever when the pool is exhausted or
      // Postgres is unreachable; callers already handle query errors.
      connectionTimeoutMillis: intFromEnv(
        'DATABASE_CONNECTION_TIMEOUT_MS',
        5_000,
      ),
      idleTimeoutMillis: intFromEnv('DATABASE_IDLE_TIMEOUT_MS', 30_000),
      // Server-side guards: a runaway query or a transaction left open by a
      // bug can no longer pin a pooled connection (and its row locks).
      // 0 disables either guard.
      statement_timeout: intFromEnv('DATABASE_STATEMENT_TIMEOUT_MS', 30_000),
      idle_in_transaction_session_timeout: intFromEnv(
        'DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS',
        30_000,
      ),
    });

    this.pool.on('error', (err) => {
      this.logger.error('Unexpected PostgreSQL pool error', err);
    });
  }

  onModuleInit(): void {
    this.logger.log(
      `DatabaseService ready (max=${(this.pool as unknown as { options: { max: number } }).options.max})`,
    );
  }

  /**
   * Runs after every onModuleDestroy hook, i.e. after pollers/relays have been
   * stopped, so in-flight work is not cut off by a closed pool.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
    this.logger.log('DatabaseService: pool closed');
  }

  /**
   * Run a single parameterised query without a transaction.
   * Acquires and releases a connection automatically.
   */
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    return this.pool.query<R>(text, values);
  }

  /** Liveness probe: a trivial round trip that proves the pool can reach Postgres. */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  /**
   * Acquire a PoolClient for manual transaction control.
   * Callers MUST call client.release() in a finally block.
   *
   * Prefer TransactionManager.execute() for the common case.
   */
  getClient(): Promise<PoolClient> {
    return this.pool.connect();
  }
}
