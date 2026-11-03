import { Injectable, NotFoundException } from '@nestjs/common';
import { MailRepository } from '../../database/repositories/mail.repository';
import type {
  ListMailCommand,
  MailDeliveryCommand,
  MailDeliveryRow,
} from '../mail.types';

/** Read side of a user's mail deliveries (list + single lookup). */
@Injectable()
export class ListMailDeliveriesUseCase {
  constructor(private readonly repository: MailRepository) {}

  list(command: ListMailCommand): Promise<MailDeliveryRow[]> {
    return this.repository.listForUser(command.userId, {
      status: command.query.status,
      campaignId: command.query.campaign_id,
      candidate: command.query.candidate,
    });
  }

  async get(command: MailDeliveryCommand): Promise<MailDeliveryRow> {
    const delivery = await this.repository.findByIdForUser(
      command.userId,
      command.deliveryId,
    );
    if (!delivery) throw new NotFoundException('Mail delivery not found');
    return delivery;
  }
}
