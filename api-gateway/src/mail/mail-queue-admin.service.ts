import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database';
import { BullMQProducerService } from '../bullmq';
import { AdminQueueActionCommand } from './mail.types';

/** Operator view of the mail pipeline: queue/delivery health and queue controls. */
@Injectable()
export class MailQueueAdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly producer: BullMQProducerService,
  ) {}

  async monitor(): Promise<Record<string, unknown>> {
    const [queue, delivery, heartbeat] = await Promise.all([
      this.producer.getCounts(),
      this.db.query<{
        sent: string;
        delivered: string;
        failed: string;
        bounced: string;
        oldest_queued: string | null;
      }>(
        "SELECT COUNT(*) FILTER (WHERE status = 'SENT')::text AS sent, COUNT(*) FILTER (WHERE status = 'DELIVERED')::text AS delivered, COUNT(*) FILTER (WHERE status = 'FAILED')::text AS failed, COUNT(*) FILTER (WHERE status = 'BOUNCED')::text AS bounced, MIN(queued_at) FILTER (WHERE status IN ('QUEUED', 'PROCESSING', 'RETRY_WAIT'))::text AS oldest_queued FROM email_deliveries",
      ),
      this.db.query<{ online: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM mail_worker_heartbeats WHERE last_seen_at > NOW() - INTERVAL '30 seconds') AS online",
      ),
    ]);
    const row = delivery.rows[0];
    const sent = Number(row?.sent ?? 0);
    const delivered = Number(row?.delivered ?? 0);
    const bounced = Number(row?.bounced ?? 0);
    return {
      queue,
      workerOnline: heartbeat.rows[0]?.online ?? false,
      sent,
      delivered,
      failed: Number(row?.failed ?? 0),
      bounceRate:
        sent + delivered + bounced ? bounced / (sent + delivered + bounced) : 0,
      deliveryRate: sent + delivered ? delivered / (sent + delivered) : 0,
      oldestQueued: row?.oldest_queued ?? null,
    };
  }

  async adminQueueAction(command: AdminQueueActionCommand): Promise<void> {
    if (command.action === 'pause') await this.producer.pause();
    if (command.action === 'resume') await this.producer.resume();
    if (command.action === 'retry-failed') await this.producer.retryFailed();
    await this.db.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, payload) VALUES ($1, $2, 'mail_queue', $3::jsonb)",
      [
        command.userId,
        `mail.queue.${command.action}`,
        JSON.stringify({ action: command.action }),
      ],
    );
  }
}
