import { Injectable } from '@nestjs/common';
import { TransactionManager } from '../../database';
import { MailAuthoringRepository } from '../../database/repositories/mail-authoring.repository';
import { InvitationComposer } from './invitation-composer';
import { singleSendTemplates } from '../domain/template-precedence';
import { resolveMailLanguage } from '../render';
import type {
  MailDeliveryRow,
  SendInvitationEmailCommand,
} from '../mail.types';

/**
 * Queues one invitation mail. Delivery row + outbox are written in the same
 * transaction; the outbox relay wakes the worker.
 */
@Injectable()
export class SendInvitationEmailUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly authoringRepository: MailAuthoringRepository,
    private readonly composer: InvitationComposer,
  ) {}

  execute(command: SendInvitationEmailCommand): Promise<MailDeliveryRow> {
    return this.tx.execute(async (client) => {
      const invite = await this.composer.requireInvite(
        client,
        command.inviteId,
        command.actorUserId,
      );
      // Campaign mail is read on the pool, not on the tx client (existing behaviour, I4).
      const campaignMail = await this.authoringRepository.findCampaignMail(
        command.actorUserId,
        invite.campaign_id,
      );
      const snapshot = campaignMail?.content_snapshot;
      // A send without a campaign design still goes out in the default
      // layout, so every message carries both html and text with one CTA.
      const mail = this.composer.composeInvitation(invite, {
        language: resolveMailLanguage(
          snapshot?.language,
          invite.language_preference,
        ),
        ...singleSendTemplates({
          snapshot,
          requestedSubject: command.subject,
          requestedBody: command.body,
          campaignDesignHtml: campaignMail?.design_html_snapshot,
        }),
      });
      return this.composer.queueDelivery(
        client,
        invite,
        command.actorUserId,
        mail,
      );
    });
  }
}
