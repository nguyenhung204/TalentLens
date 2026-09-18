import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database';
import { BullMQProducerService } from '../bullmq';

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
    this.timer = setInterval(() => void this.poll(), 1000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async poll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const result = await client.query<{ id: string; delivery_id: string }>(
        `SELECT id, delivery_id
         FROM mail_outbox
         WHERE status IN ('PENDING', 'FAILED') AND available_at <= NOW()
         ORDER BY created_at ASC
         LIMIT 50
         FOR UPDATE SKIP LOCKED`,
      );
      for (const row of result.rows) {
        await client.query(
          `UPDATE mail_outbox SET status = 'ENQUEUED', locked_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [row.id],
        );
      }
      await client.query('COMMIT');
      for (const row of result.rows) {
        try {
          await this.producer.enqueue(
            'mail.delivery',
            { deliveryId: row.delivery_id },
            { jobId: `mail-delivery:${row.delivery_id}` },
          );
        } catch (error) {
          await this.db.query(
            `UPDATE mail_outbox
             SET status = 'FAILED', last_error = $2, available_at = NOW() + INTERVAL '5 seconds', updated_at = NOW()
             WHERE id = $1`,
            [row.id, error instanceof Error ? error.message : String(error)],
          );
          this.logger.error(
            `Failed to enqueue mail delivery ${row.delivery_id}`,
          );
        }
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error(
        `Mail outbox poll failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      client.release();
      this.running = false;
    }
  }
}
