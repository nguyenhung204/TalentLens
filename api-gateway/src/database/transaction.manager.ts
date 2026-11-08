import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from './database.service';

/** Client handed out by `TransactionManager.execute` (keeps `pg` out of services). */
export type TxClient = PoolClient;

/**
 * TransactionManager — Unit-of-Work helper for transactional service operations.
 *
 * Wraps BEGIN / COMMIT / ROLLBACK so services never touch raw transaction SQL.
 * The callback receives a PoolClient that already has an active transaction;
 * callers pass it into any Repository method or OutboxService.publishEvent()
 * that needs to participate in the same atomic unit.
 *
 * Example:
 *
 *   const session = await this.tx.execute(async (client) => {
 *     const s = await this.sessionRepo.create(data, client);
 *     await this.outboxService.publishEvent(client, { ... });
 *     return s;
 *   });
 *
 * Release contract: the client is released exactly once on every path. When
 * ROLLBACK itself fails the connection may still hold an open (aborted)
 * transaction, so it is released WITH the error — pg destroys it instead of
 * returning it to the pool, and the pool opens a fresh connection on demand.
 * The error thrown to the caller is always the original failure of the work
 * (or of COMMIT/BEGIN), never the ROLLBACK error.
 */
@Injectable()
export class TransactionManager {
  private readonly logger = new Logger(TransactionManager.name);

  constructor(private readonly db: DatabaseService) {}

  async execute<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.getClient();
    let rollbackFailed = false;
    let rollbackErr: unknown;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch((rbErr: unknown) => {
        rollbackFailed = true;
        rollbackErr = rbErr;
        this.logger.error('ROLLBACK failed; destroying connection', rbErr);
      });
      throw err;
    } finally {
      // release(err) with a truthy error destroys the connection (pg-pool);
      // release(undefined) returns a clean client to the pool.
      client.release(rollbackFailed ? toReleaseError(rollbackErr) : undefined);
    }
  }
}

function toReleaseError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  return new Error(
    typeof cause === 'string' && cause ? cause : 'ROLLBACK failed',
  );
}
