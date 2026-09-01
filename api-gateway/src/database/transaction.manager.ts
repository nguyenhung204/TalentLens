import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from './database.service';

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
 */
@Injectable()
export class TransactionManager {
  private readonly logger = new Logger(TransactionManager.name);

  constructor(private readonly db: DatabaseService) {}

  async execute<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch((rbErr: unknown) => {
        // ROLLBACK failure is rare (connection closed mid-tx); log and move on.
        this.logger.error('ROLLBACK failed', rbErr);
      });
      throw err;
    } finally {
      client.release();
    }
  }
}
