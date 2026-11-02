import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailOutboxRepository, TransactionManager } from '../database';
import type { ClaimedMailOutboxRow } from '../database/repositories/mail-outbox.repository';
import { BullMQProducerService } from '../bullmq';
import { runDetached } from '../common/async-utils';

const STALE_ENQUEUED_MINUTES = 10;

@Injectable()
export class MailOutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailOutboxRelay.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly tx: TransactionManager,
    private readonly outbox: MailOutboxRepository,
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
    return this.tx.execute((client) =>
      this.outbox.claimDue(client, STALE_ENQUEUED_MINUTES),
    );
  }

  private async enqueue(row: ClaimedMailOutboxRow): Promise<void> {
    try {
      await this.producer.enqueue(
        'mail.delivery',
        { deliveryId: row.delivery_id },
        { jobId: mailJobId(row) },
      );
    } catch (error) {
      await this.outbox
        .markEnqueueFailed(
          row.id,
          error instanceof Error ? error.message : String(error),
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
