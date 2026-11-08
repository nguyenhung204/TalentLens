import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TransactionManager } from '../../database';
import { BulkAudienceRepository } from '../../database/repositories/bulk-audience.repository';
import { MailAuthoringRepository } from '../../database/repositories/mail-authoring.repository';
import { BullMQProducerService } from '../../bullmq';
import { InvitationComposer } from './invitation-composer';
import type { MailQueueProducer } from './ports';
import { bulkSendTemplates } from '../domain/template-precedence';
import { clientDesign } from '../mail-invitation.helpers';
import { MAIL_STRINGS, resolveMailLanguage } from '../render';
import type {
  BulkSendInvitationEmailsCommand,
  BulkSendItemResult,
  BulkSendResult,
} from '../mail.types';

/**
 * One transaction per invite (partial failure is reported per item); the queue
 * is only woken after every transaction has committed.
 */
@Injectable()
export class BulkSendInvitationEmailsUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly authoringRepository: MailAuthoringRepository,
    private readonly composer: InvitationComposer,
    @Inject(BullMQProducerService)
    private readonly producer: MailQueueProducer,
    private readonly audience?: BulkAudienceRepository,
  ) {}

  async execute(
    command: BulkSendInvitationEmailsCommand,
  ): Promise<BulkSendResult> {
    const details: BulkSendItemResult[] = [];
    const queuedDeliveries: string[] = [];

    for (const inviteId of command.inviteIds) {
      try {
        const result = await this.tx.execute(async (client) => {
          // First statement of the transaction: it locks the invite row, so
          // two overlapping by-filter sends of one invite run one after the other.
          if (
            command.requireSendable &&
            !(await this.audience?.isSendable(
              client,
              inviteId,
              new Date(),
              command.requireSendable,
            ))
          ) {
            throw new BadRequestException('Invite is no longer sendable');
          }
          const invite = await this.composer.requireInvite(
            client,
            inviteId,
            command.actorUserId,
          );
          // Confused deputy: a member of two orgs must not mail org B from org A.
          if (
            command.organizationId &&
            invite.organization_id !== command.organizationId
          ) {
            throw new NotFoundException('Invite not found or access denied');
          }
          if (!invite.email) {
            throw new BadRequestException('Candidate email is missing');
          }

          // Campaign mail is read on the pool, not on the tx client (existing behaviour, I4).
          const campaignMail = await this.authoringRepository.findCampaignMail(
            command.actorUserId,
            invite.campaign_id,
          );
          const snapshot = campaignMail?.content_snapshot;
          const language = resolveMailLanguage(
            command.language,
            snapshot?.language,
            invite.language_preference,
          );
          const mail = this.composer.composeInvitation(invite, {
            language,
            ...bulkSendTemplates({
              requestedSubject: command.subject,
              requestedBody: command.body,
              snapshot,
              defaultSubject: MAIL_STRINGS[language].defaultSubject,
              defaultBody: MAIL_STRINGS[language].defaultBody,
              clientDesignHtml: clientDesign(command.designHtml),
              campaignDesignHtml: campaignMail?.design_html_snapshot,
            }),
          });
          const created = await this.composer.queueDelivery(
            client,
            invite,
            command.actorUserId,
            mail,
          );
          return { delivery: created, invite };
        });

        queuedDeliveries.push(result.delivery.id);
        details.push({
          invite_id: inviteId,
          candidate_id: result.invite.candidate_id,
          candidate_name: result.invite.full_name,
          recipient: result.invite.email,
          status: 'QUEUED',
          delivery_id: result.delivery.id,
        });
      } catch (error) {
        details.push({
          invite_id: inviteId,
          status: 'FAILED',
          error:
            error instanceof Error ? error.message : 'Unknown delivery error',
        });
      }
    }

    for (const deliveryId of queuedDeliveries) {
      try {
        await this.producer.enqueue(
          'mail.delivery',
          { deliveryId },
          { jobId: `mail-delivery:${deliveryId}` },
        );
      } catch {
        // DB outbox relay guarantees delivery attempt even if queue client drops
      }
    }

    const succeeded = details.filter((d) => d.status === 'QUEUED').length;
    const failed = details.filter((d) => d.status === 'FAILED').length;

    return {
      total: command.inviteIds.length,
      succeeded,
      failed,
      details,
    };
  }
}
