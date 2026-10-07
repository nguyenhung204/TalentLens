import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseService, TransactionManager } from '../database';
import { MailRepository } from '../database/repositories/mail.repository';
import { MailAuthoringRepository } from '../database/repositories/mail-authoring.repository';
import { GrpcClientService } from '../grpc-client';
import { BullMQProducerService } from '../bullmq';
import {
  AdminQueueActionCommand,
  BulkSendInvitationEmailsCommand,
  BulkSendItemResult,
  BulkSendResult,
  GetInvitationEmailDraftsCommand,
  ListMailCommand,
  MAIL_STATUS,
  MailDeliveryCommand,
  MailDeliveryRow,
  SendInvitationEmailCommand,
} from './mail.types';

const DEFAULT_SENDER = 'interviews@mail.talentlens.vn';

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
      const subject = snapshot
        ? this.renderMailVariables(snapshot.subject, invite)
        : command.subject.trim();
      const body = snapshot
        ? this.renderMailVariables(snapshot.body, invite)
        : command.body.trim();
      // Resend scopes idempotency to the exact request body. A fixed key per
      // invite made a corrected template look like an invalid retry because
      // its HTML payload had changed. Hash the immutable delivery payload so
      // duplicate clicks remain idempotent, while edited mail gets a new send.
      const htmlBody = campaignMail?.design_html_snapshot
        ? this.renderMailHtml(campaignMail.design_html_snapshot, body, invite)
        : null;
      const sender = `${invite.recruiter_name} via TalentLens <${this.config.get<string>('MAIL_FROM_ADDRESS') || DEFAULT_SENDER}>`;
      const delivery = await this.repository.upsertDelivery(client, {
        organizationId: invite.organization_id,
        inviteId: invite.invite_id,
        campaignId: invite.campaign_id,
        candidateId: invite.candidate_id,
        createdBy: command.actorUserId,
        recipient: invite.email,
        sender,
        replyTo: invite.reply_to,
        subject,
        body,
        // Delivery owns an independent render snapshot, never a mutable template reference.
        htmlBody,
        idempotencyKey: this.deliveryIdempotencyKey(
          invite.invite_id,
          subject,
          body,
          htmlBody,
        ),
        status: MAIL_STATUS.QUEUED,
      });
      await this.repository.createOutbox(client, delivery.id);
      return delivery;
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

          const rawSubject =
            command.subject?.trim() ||
            snapshot?.subject ||
            (invite.language_preference === 'vi'
              ? 'Thư mời phỏng vấn {{campaign_title}}'
              : 'Interview invitation for {{campaign_title}}');

          const rawBody =
            command.body?.trim() ||
            snapshot?.body ||
            (invite.language_preference === 'vi'
              ? 'Chào {{candidate_name}},\n\n{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nNhấn vào link bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\nTrân trọng,\n{{recruiter_name}}'
              : 'Hello {{candidate_name}},\n\n{{organization_name}} would like to invite you to interview for the {{campaign_title}} position.\n\nStart your interview here:\n{{interview_url}}\n\nBest regards,\n{{recruiter_name}}');

          const subject = this.renderMailVariables(rawSubject, invite);
          const body = this.renderMailVariables(rawBody, invite);

          const designHtml =
            command.designHtml?.trim() ||
            campaignMail?.design_html_snapshot ||
            null;

          const defaultHtmlTemplate = `<!doctype html>
<html>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
  <body style="margin:0;padding:32px 16px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
    <table border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.08);border:1px solid #e2e8f0;">
      <tr>
        <td style="padding:32px 40px;text-align:center;">
          {{content_body}}
          <p style="margin:28px 0 0;font-size:12px;color:#94a3b8;text-align:center;border-top:1px solid #f1f5f9;padding-top:16px;">
            {{organization_name}} · TalentLens AI Interview Platform
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

          const effectiveDesignHtml = designHtml || defaultHtmlTemplate;
          const htmlBody = this.renderMailHtml(
            effectiveDesignHtml,
            rawBody,
            invite,
          );

          const sender = `${invite.recruiter_name} via TalentLens <${this.config.get<string>('MAIL_FROM_ADDRESS') || DEFAULT_SENDER}>`;

          const created = await this.repository.upsertDelivery(client, {
            organizationId: invite.organization_id,
            inviteId: invite.invite_id,
            campaignId: invite.campaign_id,
            candidateId: invite.candidate_id,
            createdBy: command.actorUserId,
            recipient: invite.email,
            sender,
            replyTo: invite.reply_to,
            subject,
            body,
            htmlBody,
            idempotencyKey: this.deliveryIdempotencyKey(
              invite.invite_id,
              subject,
              body,
              htmlBody,
            ),
            status: MAIL_STATUS.QUEUED,
          });

          await this.repository.createOutbox(client, created.id);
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
      // reintroduce unresolved variables into a recipient's mailbox.
      const invite = current.invite_id
        ? await this.repository.findInviteDetails(
            current.invite_id,
            command.userId,
            client,
          )
        : null;
      const htmlBody =
        current.html_body && invite
          ? this.renderMailHtml(current.html_body, current.body, invite)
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

  async receiveResendWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<void> {
    this.verifyWebhookSignature(headers, rawBody);
    const payload = JSON.parse(rawBody.toString('utf8')) as {
      type?: string;
      data?: { email_id?: string };
    };
    const eventType = payload.type ?? '';
    const messageId = payload.data?.email_id;
    const eventId = this.header(headers, 'svix-id');
    if (!eventType || !messageId || !eventId)
      throw new BadRequestException('Invalid Resend webhook payload');
    const inserted = await this.db.query<{ id: string }>(
      `INSERT INTO email_webhook_events (provider, provider_event_id, event_type, provider_message_id, payload)
       VALUES ('resend', $1, $2, $3, $4::jsonb) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`,
      [eventId, eventType, messageId, rawBody.toString('utf8')],
    );
    if (!inserted.rows[0]) return;
    const status =
      eventType === 'email.delivered'
        ? 'DELIVERED'
        : eventType === 'email.bounced'
          ? 'BOUNCED'
          : eventType === 'email.complained'
            ? 'COMPLAINED'
            : eventType === 'email.sent'
              ? 'SENT'
              : null;
    if (!status) return;
    // Webhooks are asynchronous and can arrive out of order. In particular,
    // Resend may deliver `email.sent` after `email.delivered`; do not let a
    // late, less-final event overwrite the state already shown to HR.
    await this.db.query(
      `UPDATE email_deliveries SET status = $2, delivered_at = CASE WHEN $2 = 'DELIVERED' THEN NOW() ELSE delivered_at END,
      failed_at = CASE WHEN $2 IN ('BOUNCED', 'COMPLAINED') THEN NOW() ELSE failed_at END, updated_at = NOW()
      WHERE provider = 'resend' AND provider_message_id = $1
        AND (status NOT IN ('DELIVERED', 'BOUNCED', 'COMPLAINED') OR status = $2)`,
      [messageId, status],
    );
  }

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

  private verifyWebhookSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): void {
    const secret = this.config.get<string>('RESEND_WEBHOOK_SECRET');
    const id = this.header(headers, 'svix-id');
    const timestamp = this.header(headers, 'svix-timestamp');
    const signature = this.header(headers, 'svix-signature');
    if (!secret || !id || !timestamp || !signature)
      throw new BadRequestException('Invalid Resend webhook signature');
    const expected = createHmac(
      'sha256',
      Buffer.from(
        secret.startsWith('whsec_') ? secret.slice(6) : secret,
        'base64',
      ),
    )
      .update(`${id}.${timestamp}.${rawBody.toString('utf8')}`)
      .digest('base64');
    const expectedBuffer = Buffer.from(expected);
    const valid = signature
      .split(' ')
      .map((item) => item.trim().replace(/^v1,/, ''))
      .some((value) => {
        const actual = Buffer.from(value);
        return (
          actual.length === expectedBuffer.length &&
          timingSafeEqual(actual, expectedBuffer)
        );
      });
    if (!valid)
      throw new BadRequestException('Invalid Resend webhook signature');
  }

  private header(
    headers: Record<string, string | string[] | undefined>,
    name: string,
  ): string | undefined {
    const value = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(value) ? value[0] : value;
  }

  private renderMailVariables(
    value: string,
    invite: {
      full_name: string;
      campaign_title: string;
      organization_name: string;
      recruiter_name: string;
      token: string;
      expires_at: Date;
    },
  ): string {
    return value
      .replaceAll('{{candidate_name}}', invite.full_name)
      .replaceAll('{{campaign_title}}', invite.campaign_title)
      .replaceAll('{{organization_name}}', invite.organization_name)
      .replaceAll('{{recruiter_name}}', invite.recruiter_name)
      .replaceAll('{{interview_url}}', this.publicInviteUrl(invite.token))
      .replaceAll('{{expires_at}}', new Date(invite.expires_at).toISOString());
  }

  /** Persist the exact HTML sent to the provider for deterministic previews and resends. */
  private renderMailHtml(
    designHtml: string,
    body: string,
    invite: {
      full_name: string;
      campaign_title: string;
      organization_name: string;
      recruiter_name: string;
      token: string;
      expires_at: Date;
    },
  ): string {
    const inviteUrl = this.publicInviteUrl(invite.token);
    let cleanBody = body;
    const designHasButton = designHtml.includes('{{interview_url}}');

    if (designHasButton) {
      // Outer design already has a CTA button: strip duplicate prompt and URL from body
      const lines = cleanBody.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
      const result: string[] = [];
      const isPrompt = (l: string) => /(link|nút|bấm|click|truy cập|bắt đầu|tham gia|phỏng vấn|interview|below|dưới|here)/i.test(l.trim());
      const isUrl = (l: string) => l.includes('{{interview_url}}') || (inviteUrl && l.includes(inviteUrl)) || /https?:\/\/[^\s]+/i.test(l);

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (isUrl(line)) {
          while (result.length > 0 && !result[result.length - 1].trim()) {
            result.pop();
          }
          if (result.length > 0 && isPrompt(result[result.length - 1])) {
            result.pop();
          }
          continue;
        }
        result.push(line);
      }
      cleanBody = result.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    } else {
      // Outer design does NOT have a button: ensure a centered CTA button is rendered
      const buttonHtml = `
<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin: 28px auto; text-align: center;">
  <tr>
    <td align="center" style="border-radius: 8px; background: #0d9488; box-shadow: 0 2px 4px rgba(13, 148, 136, 0.25);">
      <a href="${this.escapeHtml(inviteUrl)}" target="_blank" style="display: inline-block; padding: 13px 32px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none; border-radius: 8px; letter-spacing: 0.2px;">
        Tham gia phỏng vấn
      </a>
    </td>
  </tr>
</table>`;
      if (cleanBody.includes('{{interview_url}}')) {
        cleanBody = cleanBody.replace('{{interview_url}}', `\n\n${buttonHtml}\n\n`);
      } else if (cleanBody.includes(inviteUrl)) {
        cleanBody = cleanBody.replace(inviteUrl, `\n\n${buttonHtml}\n\n`);
      } else {
        cleanBody = `${cleanBody.trim()}\n\n${buttonHtml}`;
      }
    }

    // Format paragraphs centered
    const paragraphs = cleanBody
      .split(/\n\n+/)
      .map((para) => para.trim())
      .filter(Boolean)
      .map((para) => {
        if (para.includes('<table') || para.includes('role="presentation"')) {
          return para;
        }
        return `<p style="margin: 0 0 16px; text-align: center; line-height: 1.7; font-size: 15px; color: inherit;">${this.escapeHtml(para).replaceAll('\n', '<br>')}</p>`;
      });

    const formattedBody = `<div style="text-align: center; margin: 0 auto; max-width: 580px; line-height: 1.7;">${paragraphs.join('')}</div>`;

    return designHtml
      .replaceAll('{{content_body}}', formattedBody)
      .replaceAll('{{candidate_name}}', this.escapeHtml(invite.full_name))
      .replaceAll('{{campaign_title}}', this.escapeHtml(invite.campaign_title))
      .replaceAll(
        '{{organization_name}}',
        this.escapeHtml(invite.organization_name),
      )
      .replaceAll('{{recruiter_name}}', this.escapeHtml(invite.recruiter_name))
      .replaceAll('{{interview_url}}', this.escapeHtml(inviteUrl))
      .replaceAll(
        '{{expires_at}}',
        this.escapeHtml(new Date(invite.expires_at).toISOString()),
      );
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

  private escapeHtml(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  private replaceSenderAddress(sender: string): string {
    const from = this.config.get<string>('MAIL_FROM_ADDRESS') || DEFAULT_SENDER;
    return sender.replace(/<[^>]+>$/, `<${from}>`);
  }
}
