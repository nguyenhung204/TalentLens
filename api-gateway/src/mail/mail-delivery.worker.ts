import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database';
import { BullMQWorkerService } from '../bullmq';
import type { JobHandler } from '../bullmq';
import { runDetached } from '../common/async-utils';

interface MailJob {
  deliveryId: string;
}
interface MailDeliveryJobRow {
  id: string;
  idempotency_key: string;
  sender: string;
  recipient: string;
  reply_to: string | null;
  subject: string;
  body: string;
  html_body: string | null;
}
const RESEND_TIMEOUT_MS = 15_000;

class RecordedProviderFailure extends Error {}

export function escapeMailText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('\n', '<br>');
}

@Injectable()
export class MailDeliveryWorker
  implements JobHandler<MailJob>, OnModuleInit, OnModuleDestroy
{
  readonly jobName = 'mail.delivery';
  private readonly logger = new Logger(MailDeliveryWorker.name);
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly workerId = process.env.HOSTNAME ?? 'mail-worker';

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly workers: BullMQWorkerService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('MAIL_WORKER_PROCESS', 'false') !== 'true')
      return;
    this.workers.registerHandler(this);
    runDetached(this.logger, 'Mail worker heartbeat', () =>
      this.recordHeartbeat(),
    );
    this.heartbeatTimer = setInterval(
      () =>
        runDetached(this.logger, 'Mail worker heartbeat', () =>
          this.recordHeartbeat(),
        ),
      10_000,
    );
  }

  onModuleDestroy(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
  }

  async handle(data: MailJob): Promise<void> {
    const delivery = await this.claim(data.deliveryId);
    if (!delivery) {
      await this.settleOrphanedOutbox(data.deliveryId);
      return;
    }
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        // A hung provider call would otherwise hold a worker slot forever and
        // leave the delivery in PROCESSING. The Idempotency-Key makes the
        // retry after an uncertain timeout safe.
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
        headers: {
          Authorization:
            'Bearer ' + (this.config.get<string>('RESEND_API_KEY') ?? ''),
          'Content-Type': 'application/json',
          'Idempotency-Key': delivery.idempotency_key,
        },
        body: JSON.stringify({
          from: delivery.sender,
          to: [delivery.recipient],
          ...(delivery.reply_to ? { reply_to: delivery.reply_to } : {}),
          subject: delivery.subject,
          text: delivery.body,
          ...(delivery.html_body
            ? {
                html: delivery.html_body.replace(
                  '{{content_body}}',
                  escapeMailText(delivery.body),
                ),
              }
            : {}),
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        id?: string;
        message?: string;
      };
      if (!response.ok) {
        const message =
          payload.message ?? 'Resend returned HTTP ' + response.status;
        const retryable = response.status === 429 || response.status >= 500;
        await this.fail(delivery.id, message, retryable);
        if (retryable) throw new RecordedProviderFailure(message);
        return;
      }
      await this.db.query(
        "UPDATE email_deliveries SET status = 'SENT', provider_message_id = $2, sent_at = NOW(), updated_at = NOW(), last_error = NULL WHERE id = $1",
        [delivery.id, payload.id ?? null],
      );
      await this.db.query(
        "UPDATE mail_outbox SET status = 'DONE', updated_at = NOW() WHERE delivery_id = $1",
        [delivery.id],
      );
    } catch (error) {
      if (!(error instanceof RecordedProviderFailure)) {
        await this.fail(
          delivery.id,
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
      throw error;
    }
  }

  private async claim(deliveryId: string): Promise<MailDeliveryJobRow | null> {
    const result = await this.db.query<MailDeliveryJobRow>(
      "UPDATE email_deliveries SET status = 'PROCESSING', processing_at = NOW(), attempts = attempts + 1, updated_at = NOW() WHERE id = $1 AND (status IN ('QUEUED', 'RETRY_WAIT') OR (status = 'PROCESSING' AND processing_at < NOW() - INTERVAL '5 minutes')) RETURNING id, idempotency_key, sender, recipient, reply_to, subject, body, html_body",
      [deliveryId],
    );
    return result.rows[0] ?? null;
  }

  /**
   * A re-enqueued job whose delivery already reached a terminal state (e.g. the
   * worker crashed between the two outcome UPDATEs) must close its outbox row,
   * otherwise the relay's stale-ENQUEUED reclaim would loop on it forever.
   */
  private async settleOrphanedOutbox(deliveryId: string): Promise<void> {
    await this.db.query(
      `UPDATE mail_outbox SET status = 'DONE', updated_at = NOW()
       WHERE delivery_id = $1 AND status = 'ENQUEUED'
         AND EXISTS (
           SELECT 1 FROM email_deliveries
           WHERE id = $1
             AND status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED')
         )`,
      [deliveryId],
    );
  }

  private async fail(
    deliveryId: string,
    message: string,
    retryable: boolean,
  ): Promise<void> {
    const deliveryStatus = retryable ? 'RETRY_WAIT' : 'FAILED';
    const outboxStatus = retryable ? 'FAILED' : 'DONE';
    // Keep the status values in the SQL literal.  PostgreSQL can otherwise
    // infer conflicting types for the same parameter when it is assigned to a
    // VARCHAR column and also compared in a CASE expression.  A failed error
    // update used to leave the delivery stuck in PROCESSING indefinitely.
    const failedAt = retryable ? 'failed_at' : 'NOW()';
    const availableAt = retryable
      ? "NOW() + (LEAST(300, POWER(2, attempts + 1) * 5) * INTERVAL '1 second')"
      : 'available_at';
    await this.db.query(
      `UPDATE email_deliveries SET status = '${deliveryStatus}', last_error = $2,
       failed_at = ${failedAt}, updated_at = NOW() WHERE id = $1`,
      [deliveryId, message],
    );
    await this.db.query(
      `UPDATE mail_outbox SET status = '${outboxStatus}', last_error = $2,
       attempts = attempts + 1, available_at = ${availableAt}, updated_at = NOW()
       WHERE delivery_id = $1`,
      [deliveryId, message],
    );
    this.logger.warn(
      'Mail delivery ' +
        deliveryId +
        (retryable ? ' will retry: ' : ' failed: ') +
        message,
    );
  }

  private async recordHeartbeat(): Promise<void> {
    await this.db
      .query(
        'INSERT INTO mail_worker_heartbeats (worker_id, metadata) VALUES ($1, $2::jsonb) ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = NOW(), metadata = EXCLUDED.metadata',
        [
          this.workerId,
          JSON.stringify({
            concurrency: this.config.get<string>(
              'MAIL_WORKER_CONCURRENCY',
              '2',
            ),
          }),
        ],
      )
      .catch((error: unknown) =>
        this.logger.warn('Mail worker heartbeat failed: ' + String(error)),
      );
  }
}
