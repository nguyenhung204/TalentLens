import { Injectable } from '@nestjs/common';
import { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { DatabaseService } from './database.service';

/**
 * BaseRepository — shared query helpers for all domain repositories.
 *
 * Every repository extends this class and gains:
 *   - this.query(sql, params)       — run on the shared pool
 *   - this.queryOne(sql, params)    — single row or null
 *   - this.queryWith(client, sql, params) — run on a specific PoolClient (for transactions)
 *
 * Repositories NEVER export raw Pool or PoolClient. Services call repository
 * methods; for transactional operations they pass a PoolClient from
 * TransactionManager.execute().
 */
@Injectable()
export class BaseRepository {
  constructor(protected readonly db: DatabaseService) {}

  /** Execute a parameterised query on the shared pool. */
  protected query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    return this.db.query<R>(text, values);
  }

  /** Execute on a specific client (for use inside transactions). */
  protected queryWith<R extends QueryResultRow = QueryResultRow>(
    client: PoolClient,
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    return client.query<R>(text, values);
  }

  /** Single row or null. */
  protected async queryOne<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<R | null> {
    const result = await this.db.query<R>(text, values);
    return result.rows[0] ?? null;
  }

  /** Single row or null — on a transaction client. */
  protected async queryOneWith<R extends QueryResultRow = QueryResultRow>(
    client: PoolClient,
    text: string,
    values?: unknown[],
  ): Promise<R | null> {
    const result = await client.query<R>(text, values);
    return result.rows[0] ?? null;
  }
}
