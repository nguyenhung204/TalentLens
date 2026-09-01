import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

/**
 * DatabaseService — singleton PostgreSQL connection pool.
 *
 * Single source of truth for all DB access in the api-gateway. Replace the
 * previous pattern of one Pool per module (10 separate pg.provider.ts files)
 * with one @Global pool shared by every service.
 *
 * Pool size: 20 connections by default, enough headroom for all modules
 * without hitting Postgres `max_connections` with multiple replicas.
 * Override with DATABASE_POOL_MAX env var.
 *
 * Usage in services:
 *   constructor(private readonly db: DatabaseService) {}
 *   await this.db.query('SELECT ...', [param]);
 *   const client = await this.db.getClient(); // for transactions
 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor(private readonly configService: ConfigService) {
    const connectionString =
      configService.get<string>('DATABASE_URL') ??
      'postgresql://interview:interview_secret@postgres:5432/interview_platform';

    const max = parseInt(
      configService.get<string>('DATABASE_POOL_MAX') ?? '20',
      10,
    );

    this.pool = new Pool({ connectionString, max });

    this.pool.on('error', (err) => {
      this.logger.error('Unexpected PostgreSQL pool error', err);
    });
  }

  onModuleInit(): void {
    this.logger.log(
      `DatabaseService ready (max=${(this.pool as unknown as { options: { max: number } }).options.max})`,
    );
  }

  async onModuleDestroy(): Promise<void> {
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
