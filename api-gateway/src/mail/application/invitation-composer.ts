import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionManager } from '../../database';
import {
  MailRepository,
  type MailInviteDetails,
} from '../../database/repositories/mail.repository';
import type { TxClient } from '../../admin-ops/tx-client';
import {
  DEFAULT_SENDER,
  deliveryIdempotencyKey,
  type PreviewInvite,
} from '../mail-invitation.helpers';
import {
  renderInvitationMail,
  type MailLanguage,
  type RenderedInvitationMail,
} from '../render';
import { MAIL_STATUS, type MailDeliveryRow } from '../mail.types';

export interface ComposeInput {
  language: MailLanguage;
  subjectTemplate: string;
  bodyTemplate: string;
  designHtml: string | null;
}

/** Shared invite lookup, rendering and delivery persistence for the invitation use-cases. */
@Injectable()
export class InvitationComposer {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailRepository,
    private readonly config: ConfigService,
  ) {}

  /** Invite visible to the actor, read on the given tx client, or the 404 the API contract expects. */
  async requireInvite(
    client: TxClient,
    inviteId: string,
    actorUserId: string,
  ): Promise<MailInviteDetails> {
    const invite = await this.repository.findInviteDetails(
      inviteId,
      actorUserId,
      client,
    );
    if (!invite)
      throw new NotFoundException('Invite not found or access denied');
    return invite;
  }

  /** Reads the invite on a short-lived transaction (no client held afterwards). */
  loadInvite(
    inviteId: string,
    actorUserId: string,
  ): Promise<MailInviteDetails> {
    return this.tx.execute((client) =>
      this.requireInvite(client, inviteId, actorUserId),
    );
  }

  composeInvitation(
    invite: PreviewInvite,
    input: ComposeInput,
  ): RenderedInvitationMail {
    return renderInvitationMail({
      ...input,
      inviteUrl: this.publicInviteUrl(invite.token),
      invite,
    });
  }

  /** Delivery owns an independent render snapshot, never a mutable template reference. */
  async queueDelivery(
    client: TxClient,
    invite: MailInviteDetails,
    actorUserId: string,
    mail: RenderedInvitationMail,
  ): Promise<MailDeliveryRow> {
    const sender = `${invite.recruiter_name} via TalentLens <${this.fromAddress()}>`;
    const delivery = await this.repository.upsertDelivery(client, {
      organizationId: invite.organization_id,
      inviteId: invite.invite_id,
      campaignId: invite.campaign_id,
      candidateId: invite.candidate_id,
      createdBy: actorUserId,
      recipient: invite.email,
      sender,
      replyTo: invite.reply_to,
      subject: mail.subject,
      // `body` is the plain-text part sent alongside the HTML.
      body: mail.text,
      htmlBody: mail.html,
      // Resend scopes idempotency to the exact request body: hash the payload
      // so duplicate clicks stay idempotent while edited mail is a new send.
      idempotencyKey: deliveryIdempotencyKey(
        invite.invite_id,
        mail.subject,
        mail.text,
        mail.html,
      ),
      status: MAIL_STATUS.QUEUED,
    });
    await this.repository.createOutbox(client, delivery.id);
    return delivery;
  }

  fromAddress(): string {
    return this.config.get<string>('MAIL_FROM_ADDRESS') || DEFAULT_SENDER;
  }

  publicInviteUrl(token: string): string {
    const baseUrl =
      this.config.get<string>('PUBLIC_APP_URL') ||
      this.config.get<string>('FRONTEND_PUBLIC_URL') ||
      'http://localhost:3000';
    return `${baseUrl.replace(/\/$/, '')}/i/${token}`;
  }
}
