import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database';
import { PoolClient } from 'pg';
import { BullMQProducerService } from '../bullmq';
import { runDetached } from '../common/async-utils';

const STALE_ENQUEUED_MINUTES = 10;

interface ClaimedMailOutboxRow {
  id: string;
  delivery_id: string;
  attempts: number;
  locked_at: Date;
  previous_status: string;
}

@Injectable()
export class MailOutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailOutboxRelay.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly producer: BullMQProducerService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('MAIL_OUTBOX_RELAY_ENABLED', 'true') !== 'true')
      return;
    this.timer = setInterval(
      () => runDetached(this.logger, 'Mail outbox poll', () => this.poll()),
      1000,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async poll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const rows = await this.claimBatch();
      for (const row of rows) {
        await this.enqueue(row);
      }
    } catch (error) {
      this.logger.error(
        `Mail outbox poll failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * Claim due rows in a short transaction. Rows stuck in ENQUEUED (job lost
   * from Redis, or a worker crashed before recording an outcome) are reclaimed
   * after STALE_ENQUEUED_MINUTES; the worker's claim() keeps a re-run safe.
   */
  private async claimBatch(): Promise<ClaimedMailOutboxRow[]> {
    let client: PoolClient | null = null;
    try {
      client = await this.db.getClient();
      await client.query('BEGIN');
      const result = await client.query<ClaimedMailOutboxRow>(
        `WITH due AS (
           SELECT id, status AS previous_status
           FROM mail_outbox
           WHERE (status IN ('PENDING', 'FAILED') AND available_at <= NOW())
              OR (status = 'ENQUEUED'
                  AND locked_at < NOW() - ($1 * INTERVAL '1 minute'))
           ORDER BY created_at ASC
           LIMIT 50
           FOR UPDATE SKIP LOCKED
         )
         UPDATE mail_outbox m
         SET status = 'ENQUEUED', locked_at = NOW(), updated_at = NOW()
         FROM due
         WHERE m.id = due.id
         RETURNING m.id, m.delivery_id, m.attempts, m.locked_at,
                   due.previous_status`,
        [STALE_ENQUEUED_MINUTES],
      );
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client?.release();
    }
  }

  private async enqueue(row: ClaimedMailOutboxRow): Promise<void> {
    try {
      await this.producer.enqueue(
        'mail.delivery',
        { deliveryId: row.delivery_id },
        { jobId: mailJobId(row) },
      );
    } catch (error) {
      await this.db
        .query(
          `UPDATE mail_outbox
           SET status = 'FAILED', last_error = $2, available_at = NOW() + INTERVAL '5 seconds', updated_at = NOW()
           WHERE id = $1`,
          [row.id, error instanceof Error ? error.message : String(error)],
        )
        .catch((dbError: unknown) =>
          this.logger.error(
            `Failed to record mail enqueue failure ${row.delivery_id}: ${String(dbError)}`,
          ),
        );
      this.logger.error(`Failed to enqueue mail delivery ${row.delivery_id}`);
    }
  }
}

/**
 * BullMQ silently ignores add() for an existing jobId, including one kept in
 * the failed set (removeOnFail: false). The very first attempt shares the id
 * MailService uses for its direct enqueue so the two dedupe; every later
 * re-enqueue gets a per-attempt suffix so it cannot collide with a stale job.
 */
export function mailJobId(row: {
  delivery_id: string;
  attempts: number;
  locked_at: Date | string;
  previous_status: string;
}): string {
  const base = `mail-delivery:${row.delivery_id}`;
  if (row.previous_status === 'PENDING' && Number(row.attempts) === 0) {
    return base;
  }
  return `${base}:${row.attempts}-${new Date(row.locked_at).getTime()}`;
}
