import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { DatabaseService, TransactionManager } from '../database';
import { MailRepository } from '../database/repositories/mail.repository';
import { MailAuthoringRepository } from '../database/repositories/mail-authoring.repository';
import { GrpcClientService } from '../grpc-client';
import { BullMQProducerService } from '../bullmq';
import type { PoolClient } from 'pg';
import { sanitizeMailDesignHtml } from './html-sanitizer';
import type { MailInviteDetails } from '../database/repositories/mail.repository';
import {
  MAIL_STRINGS,
  renderInvitationMail,
  resolveMailLanguage,
  type MailLanguage,
  type RenderedInvitationMail,
} from './render';
import {
  BulkSendInvitationEmailsCommand,
  BulkSendItemResult,
  BulkSendResult,
  GetInvitationEmailDraftsCommand,
  ListMailCommand,
  MAIL_STATUS,
  MailDeliveryCommand,
  MailDeliveryRow,
  PreviewMailCommand,
  SendInvitationEmailCommand,
} from './mail.types';

const DEFAULT_SENDER = 'interviews@mail.talentlens.vn';
const PREVIEW_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

type PreviewInvite = Pick<
  MailInviteDetails,
  | 'full_name'
  | 'campaign_title'
  | 'organization_name'
  | 'recruiter_name'
  | 'token'
  | 'expires_at'
  | 'language_preference'
>;

@Injectable()
export class MailService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tx: TransactionManager,
    private readonly repository: MailRepository,
    private readonly authoringRepository: MailAuthoringRepository,
    private readonly grpc: GrpcClientService,
    private readonly config: ConfigService,
    private readonly producer: BullMQProducerService,
  ) {}

  async getInvitationEmailDrafts(command: GetInvitationEmailDraftsCommand) {
    const client = await this.db.getClient();
    try {
      const invite = await this.repository.findInviteDetails(
        command.inviteId,
        command.actorUserId,
        client,
      );
      if (!invite)
        throw new NotFoundException('Invite not found or access denied');
      return this.grpc.callGenerateInvitationEmailDrafts({
        inviteId: invite.invite_id,
        candidateName: invite.full_name,
        candidateEmail: invite.email,
        jobTitle: invite.campaign_title,
        organizationName: invite.organization_name,
        interviewUrl: this.publicInviteUrl(invite.token),
        expiresAt: new Date(invite.expires_at).toISOString(),
        recruiterName: invite.recruiter_name,
        language: invite.language_preference ?? 'en',
      });
    } finally {
      client.release();
    }
  }

  async sendInvitationEmail(
    command: SendInvitationEmailCommand,
  ): Promise<MailDeliveryRow> {
    return this.tx.execute(async (client) => {
      const invite = await this.repository.findInviteDetails(
        command.inviteId,
        command.actorUserId,
        client,
      );
      if (!invite)
        throw new NotFoundException('Invite not found or access denied');
      const campaignMail = await this.authoringRepository.findCampaignMail(
        command.actorUserId,
        invite.campaign_id,
      );
      const snapshot = campaignMail?.content_snapshot;
      // A send without a campaign design still goes out in the default
      // layout, so every message carries both html and text with one CTA.
      const mail = this.composeInvitation(invite, {
        language: resolveMailLanguage(
          snapshot?.language,
          invite.language_preference,
        ),
        subjectTemplate: snapshot?.subject ?? command.subject.trim(),
        bodyTemplate: snapshot?.body ?? command.body.trim(),
        designHtml: campaignMail?.design_html_snapshot ?? null,
      });
      return this.queueDelivery(client, invite, command.actorUserId, mail);
    });
  }

  async bulkSendInvitationEmails(
    command: BulkSendInvitationEmailsCommand,
  ): Promise<BulkSendResult> {
    const details: BulkSendItemResult[] = [];
    const queuedDeliveries: string[] = [];

    for (const inviteId of command.inviteIds) {
      try {
        const result = await this.tx.execute(async (client) => {
          const invite = await this.repository.findInviteDetails(
            inviteId,
            command.actorUserId,
            client,
          );
          if (!invite) {
            throw new NotFoundException('Invite not found or access denied');
          }
          if (!invite.email) {
            throw new BadRequestException('Candidate email is missing');
          }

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
          const mail = this.composeInvitation(invite, {
            language,
            subjectTemplate:
              command.subject?.trim() ||
              snapshot?.subject ||
              MAIL_STRINGS[language].defaultSubject,
            bodyTemplate:
              command.body?.trim() ||
              snapshot?.body ||
              MAIL_STRINGS[language].defaultBody,
            designHtml:
              this.clientDesign(command.designHtml) ||
              campaignMail?.design_html_snapshot ||
              null,
          });
          const created = await this.queueDelivery(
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

  /**
   * Renders with the exact code path used for sending, so the HR preview
   * shows what the candidate receives.  With an invite id the real invite
   * values (organisation, recruiter, link, expiry) are used.
   */
  async preview(command: PreviewMailCommand): Promise<RenderedInvitationMail> {
    let invite: PreviewInvite = this.sampleInvite(command.language);
    if (command.inviteId) {
      const client = await this.db.getClient();
      try {
        const found = await this.repository.findInviteDetails(
          command.inviteId,
          command.actorUserId,
          client,
        );
        if (!found)
          throw new NotFoundException('Invite not found or access denied');
        invite = found;
      } finally {
        client.release();
      }
    }
    const language = resolveMailLanguage(
      command.language,
      invite.language_preference,
    );
    return this.composeInvitation(invite, {
      language,
      subjectTemplate:
        command.subject?.trim() || MAIL_STRINGS[language].defaultSubject,
      bodyTemplate: command.body?.trim() || MAIL_STRINGS[language].defaultBody,
      designHtml: this.clientDesign(command.designHtml),
    });
  }

  /** Design HTML sent by the browser gets the same sanitizer as saved designs. */
  private clientDesign(designHtml: string | undefined): string | null {
    return designHtml?.trim() ? sanitizeMailDesignHtml(designHtml) : null;
  }

  async list(command: ListMailCommand): Promise<MailDeliveryRow[]> {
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

  async resend(command: MailDeliveryCommand): Promise<MailDeliveryRow> {
    const current = await this.get(command);
    if (
      current.status !== MAIL_STATUS.BOUNCED &&
      current.status !== MAIL_STATUS.FAILED
    ) {
      throw new BadRequestException(
        'Only bounced or failed mail can be resent',
      );
    }
    return this.tx.execute(async (client) => {
      // Older deliveries stored the design shell with its placeholders. Render
      // it again from the original invite before cloning so a resend cannot
      // reintroduce unresolved variables into a recipient's mailbox.  Newer
      // deliveries already hold the final HTML and are cloned unchanged.
      const invite = current.invite_id
        ? await this.repository.findInviteDetails(
            current.invite_id,
            command.userId,
            client,
          )
        : null;
      const htmlBody =
        current.html_body?.includes('{{content_body}}') && invite
          ? this.composeInvitation(invite, {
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
        this.replaceSenderAddress(current.sender),
        `${current.idempotency_key}:resend:${Date.now()}`,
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

  private composeInvitation(
    invite: PreviewInvite,
    input: {
      language: MailLanguage;
      subjectTemplate: string;
      bodyTemplate: string;
      designHtml: string | null;
    },
  ): RenderedInvitationMail {
    return renderInvitationMail({
      ...input,
      inviteUrl: this.publicInviteUrl(invite.token),
      invite,
    });
  }

  /** Delivery owns an independent render snapshot, never a mutable template reference. */
  private async queueDelivery(
    client: PoolClient,
    invite: MailInviteDetails,
    actorUserId: string,
    mail: RenderedInvitationMail,
  ): Promise<MailDeliveryRow> {
    const sender = `${invite.recruiter_name} via TalentLens <${this.config.get<string>('MAIL_FROM_ADDRESS') || DEFAULT_SENDER}>`;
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
      idempotencyKey: this.deliveryIdempotencyKey(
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

  private sampleInvite(language?: MailLanguage): PreviewInvite {
    const vi = language !== 'en';
    return {
      full_name: vi ? 'Nguyễn Văn An' : 'Alex Morgan',
      campaign_title: vi ? 'Kỹ sư Backend' : 'Backend Engineer',
      organization_name: 'TalentLens',
      recruiter_name: vi ? 'Bộ phận Tuyển dụng' : 'Recruiting Team',
      token: 'preview',
      expires_at: new Date(Date.now() + PREVIEW_EXPIRY_MS),
      language_preference: language ?? null,
    };
  }

  private publicInviteUrl(token: string): string {
    const baseUrl =
      this.config.get<string>('PUBLIC_APP_URL') ||
      this.config.get<string>('FRONTEND_PUBLIC_URL') ||
      'http://localhost:3000';
    return `${baseUrl.replace(/\/$/, '')}/i/${token}`;
  }

  private deliveryIdempotencyKey(
    inviteId: string,
    subject: string,
    body: string,
    htmlBody: string | null,
  ): string {
    const fingerprint = createHash('sha256')
      .update(`${subject}\u0000${body}\u0000${htmlBody ?? ''}`)
      .digest('hex');
    return `invitation:${inviteId}:${fingerprint}`;
  }

  private replaceSenderAddress(sender: string): string {
    const from = this.config.get<string>('MAIL_FROM_ADDRESS') || DEFAULT_SENDER;
    return sender.replace(/<[^>]+>$/, `<${from}>`);
  }
}
