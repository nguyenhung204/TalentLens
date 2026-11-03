import { Injectable } from '@nestjs/common';
import { AuditLogRepository, MailDeliveryRepository } from '../database';
import { BullMQProducerService } from '../bullmq';
import { AdminQueueActionCommand } from './mail.types';

/** Operator view of the mail pipeline: queue/delivery health and queue controls. */
@Injectable()
export class MailQueueAdminService {
  constructor(
    private readonly deliveries: MailDeliveryRepository,
    private readonly auditLogs: AuditLogRepository,
    private readonly producer: BullMQProducerService,
  ) {}

  async monitor(): Promise<Record<string, unknown>> {
    const [queue, delivery, heartbeat] = await Promise.all([
      this.producer.getCounts(),
      this.deliveries.deliveryStats(),
      this.deliveries.isWorkerOnline(),
    ]);
    const row = delivery;
    const sent = Number(row?.sent ?? 0);
    const delivered = Number(row?.delivered ?? 0);
    const bounced = Number(row?.bounced ?? 0);
    return {
      queue,
      workerOnline: heartbeat ?? false,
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
    await this.auditLogs.insertMailQueueAction(
      command.userId,
      `mail.queue.${command.action}`,
      { action: command.action },
    );
  }
}
