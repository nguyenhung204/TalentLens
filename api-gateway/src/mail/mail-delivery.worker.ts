import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailDeliveryRepository, MailOutboxRepository } from '../database';
import type { MailDeliveryJobRow } from '../database/repositories/mail-delivery.repository';
import { BullMQWorkerService } from '../bullmq';
import type { JobHandler } from '../bullmq';
import { runDetached } from '../common/async-utils';

interface MailJob {
  deliveryId: string;
}
const RESEND_TIMEOUT_MS = 15_000;

class RecordedProviderFailure extends Error {}

@Injectable()
export class MailDeliveryWorker
  implements JobHandler<MailJob>, OnModuleInit, OnModuleDestroy
{
  readonly jobName = 'mail.delivery';
  private readonly logger = new Logger(MailDeliveryWorker.name);
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly workerId = process.env.HOSTNAME ?? 'mail-worker';

  constructor(
    private readonly deliveries: MailDeliveryRepository,
    private readonly outbox: MailOutboxRepository,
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
          // html_body is the final document rendered at enqueue time.
          ...(delivery.html_body ? { html: delivery.html_body } : {}),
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
      await this.deliveries.markSent(delivery.id, payload.id ?? null);
      await this.outbox.markDone(delivery.id);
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
    return this.deliveries.claimForProcessing(deliveryId);
  }

  /**
   * A re-enqueued job whose delivery already reached a terminal state (e.g. the
   * worker crashed between the two outcome UPDATEs) must close its outbox row,
   * otherwise the relay's stale-ENQUEUED reclaim would loop on it forever.
   */
  private async settleOrphanedOutbox(deliveryId: string): Promise<void> {
    await this.outbox.settleIfDeliveryTerminal(deliveryId);
  }

  private async fail(
    deliveryId: string,
    message: string,
    retryable: boolean,
  ): Promise<void> {
    await this.deliveries.markFailure(deliveryId, message, retryable);
    await this.outbox.markDeliveryFailure(deliveryId, message, retryable);
    this.logger.warn(
      'Mail delivery ' +
        deliveryId +
        (retryable ? ' will retry: ' : ' failed: ') +
        message,
    );
  }

  private async recordHeartbeat(): Promise<void> {
    await this.deliveries
      .recordWorkerHeartbeat(
        this.workerId,
        JSON.stringify({
          concurrency: this.config.get<string>('MAIL_WORKER_CONCURRENCY', '2'),
        }),
      )
      .catch((error: unknown) =>
        this.logger.warn('Mail worker heartbeat failed: ' + String(error)),
      );
  }
}
