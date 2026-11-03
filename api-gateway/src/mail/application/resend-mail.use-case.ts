import { BadRequestException, Injectable } from '@nestjs/common';
import { TransactionManager } from '../../database';
import { MailRepository } from '../../database/repositories/mail.repository';
import { InvitationComposer } from './invitation-composer';
import { ListMailDeliveriesUseCase } from './list-mail-deliveries.use-case';
import {
  canResend,
  needsLegacyRerender,
  resendIdempotencyKey,
} from '../domain/resend-policy';
import { replaceSenderAddress } from '../mail-invitation.helpers';
import { resolveMailLanguage } from '../render';
import {
  MAIL_STATUS,
  type MailDeliveryCommand,
  type MailDeliveryRow,
} from '../mail.types';

/** Clones a bounced/failed delivery as a fresh queued one (outbox + audit in the same tx). */
@Injectable()
export class ResendMailUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailRepository,
    private readonly composer: InvitationComposer,
    private readonly deliveries: ListMailDeliveriesUseCase,
  ) {}

  async execute(command: MailDeliveryCommand): Promise<MailDeliveryRow> {
    const current = await this.deliveries.get(command);
    if (!canResend(current.status)) {
      throw new BadRequestException(
        'Only bounced or failed mail can be resent',
      );
    }
    return this.tx.execute(async (client) => {
      const invite = current.invite_id
        ? await this.repository.findInviteDetails(
            current.invite_id,
            command.userId,
            client,
          )
        : null;
      const htmlBody =
        needsLegacyRerender(current.html_body) && invite
          ? this.composer.composeInvitation(invite, {
              language: resolveMailLanguage(invite.language_preference),
              subjectTemplate: current.subject,
              bodyTemplate: current.body,
              designHtml: current.html_body,
            }).html
          : current.html_body;
      const delivery = await this.repository.cloneForResend(
        client,
        current.id,
        command.userId,
        replaceSenderAddress(current.sender, this.composer.fromAddress()),
        resendIdempotencyKey(current.idempotency_key),
        MAIL_STATUS.QUEUED,
        htmlBody,
      );
      await this.repository.createOutbox(client, delivery.id);
      await this.repository.createAuditLog(
        client,
        current.organization_id,
        command.userId,
        delivery.id,
        current.id,
      );
      return delivery;
    });
  }
}
