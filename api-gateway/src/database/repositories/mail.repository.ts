import { PoolClient } from 'pg';
import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type { MailDeliveryRow } from '../types/mail-delivery.types';

export interface MailInviteDetails {
  invite_id: string;
  token: string;
  expires_at: Date;
  campaign_id: string;
  campaign_title: string;
  organization_id: string;
  candidate_id: string;
  email: string;
  full_name: string;
  reply_to: string;
  recruiter_name: string;
  organization_name: string;
  language_preference: string | null;
}
export interface MailListFilters {
  status?: string;
  campaignId?: string;
  candidate?: string;
}
export interface CreateMailDeliveryInput {
  organizationId: string;
  inviteId: string | null;
  campaignId: string | null;
  candidateId: string | null;
  createdBy: string | null;
  recipient: string;
  sender: string;
  replyTo?: string | null;
  subject: string;
  body: string;
  htmlBody?: string | null;
  provider?: string;
  idempotencyKey: string;
  status: string;
}

@Injectable()
export class MailRepository extends BaseRepository {
  async findInviteDetails(
    inviteId: string,
    actorUserId: string,
    client: PoolClient,
  ): Promise<MailInviteDetails | null> {
    return this.queryOneWith<MailInviteDetails>(
      client,
      `SELECT i.id AS invite_id, i.token, i.expires_at, c.id AS campaign_id, c.title AS campaign_title,
              o.id AS organization_id, o.name AS organization_name, candidate.id AS candidate_id,
              candidate.email, candidate.full_name, actor.email AS reply_to, actor.email AS recruiter_name,
              c.language_preference
       FROM invites i JOIN campaigns c ON c.id = i.campaign_id JOIN organizations o ON o.id = c.organization_id
       JOIN candidates candidate ON candidate.id = i.candidate_id
       JOIN organization_members om ON om.org_id = o.id AND om.user_id = $2
       JOIN users actor ON actor.id = om.user_id WHERE i.id = $1 FOR SHARE`,
      [inviteId, actorUserId],
    );
  }

  async upsertDelivery(
    client: PoolClient,
    input: CreateMailDeliveryInput,
  ): Promise<MailDeliveryRow> {
    const result = await this.queryWith<MailDeliveryRow>(
      client,
      `INSERT INTO email_deliveries (organization_id, invite_id, campaign_id, candidate_id, created_by,
         recipient, sender, reply_to, subject, body, html_body, provider, idempotency_key, status)
       VALUES ($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (idempotency_key) DO UPDATE SET
         status = CASE
           WHEN email_deliveries.status IN ('QUEUED', 'PROCESSING', 'RETRY_WAIT') THEN email_deliveries.status
           ELSE 'QUEUED'
         END,
         subject = EXCLUDED.subject,
         body = EXCLUDED.body,
         html_body = EXCLUDED.html_body,
         sender = EXCLUDED.sender,
         reply_to = EXCLUDED.reply_to,
         queued_at = CASE
           WHEN email_deliveries.status NOT IN ('QUEUED', 'PROCESSING', 'RETRY_WAIT') THEN NOW()
           ELSE email_deliveries.queued_at
         END,
         updated_at = NOW()
       RETURNING *`,
      [
        input.organizationId,
        input.inviteId,
        input.campaignId,
        input.candidateId,
        input.createdBy,
        input.recipient,
        input.sender,
        input.replyTo ?? null,
        input.subject,
        input.body,
        input.htmlBody ?? null,
        input.provider ?? 'resend',
        input.idempotencyKey,
        input.status,
      ],
    );
    return result.rows[0];
  }

  async createOutbox(client: PoolClient, deliveryId: string): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO mail_outbox (delivery_id) VALUES ($1)
       ON CONFLICT (delivery_id) DO UPDATE SET
         status = 'PENDING',
         available_at = NOW(),
         locked_at = NULL,
         last_error = NULL,
         attempts = 0,
         updated_at = NOW()
       WHERE mail_outbox.status IN ('DONE', 'FAILED')`,
      [deliveryId],
    );
  }

  async listForUser(
    userId: string,
    filters: MailListFilters,
  ): Promise<MailDeliveryRow[]> {
    const values: unknown[] = [userId];
    const where = ['om.user_id = $1'];
    if (filters.status) {
      values.push(filters.status.toUpperCase());
      where.push(`d.status = $${values.length}`);
    }
    if (filters.campaignId) {
      values.push(filters.campaignId);
      where.push(`d.campaign_id = $${values.length}`);
    }
    if (filters.candidate) {
      values.push(`%${filters.candidate}%`);
      where.push(
        `(candidate.full_name ILIKE $${values.length} OR d.recipient ILIKE $${values.length})`,
      );
    }
    const result = await this.query<MailDeliveryRow>(
      `SELECT d.*, candidate.full_name AS candidate_name, c.title AS campaign_title FROM email_deliveries d
       JOIN organization_members om ON om.org_id = d.organization_id LEFT JOIN candidates candidate ON candidate.id = d.candidate_id
       LEFT JOIN campaigns c ON c.id = d.campaign_id WHERE ${where.join(' AND ')} ORDER BY d.created_at DESC LIMIT 200`,
      values,
    );
    return result.rows;
  }

  async findByIdForUser(
    userId: string,
    deliveryId: string,
  ): Promise<MailDeliveryRow | null> {
    return this.queryOne<MailDeliveryRow>(
      `SELECT d.*, candidate.full_name AS candidate_name, c.title AS campaign_title FROM email_deliveries d
       JOIN organization_members om ON om.org_id = d.organization_id AND om.user_id = $1
       LEFT JOIN candidates candidate ON candidate.id = d.candidate_id LEFT JOIN campaigns c ON c.id = d.campaign_id WHERE d.id = $2`,
      [userId, deliveryId],
    );
  }

  async cloneForResend(
    client: PoolClient,
    currentId: string,
    userId: string,
    sender: string,
    idempotencyKey: string,
    status: string,
    htmlBody: string | null,
  ): Promise<MailDeliveryRow> {
    const result = await this.queryWith<MailDeliveryRow>(
      client,
      `INSERT INTO email_deliveries (organization_id, invite_id, campaign_id, candidate_id, created_by,
         recipient, sender, reply_to, subject, body, html_body, provider, idempotency_key, status)
       SELECT organization_id, invite_id, campaign_id, candidate_id, $1, recipient, $2, reply_to,
              subject, body, COALESCE($5, html_body), provider, $3, $4
       FROM email_deliveries WHERE id = $6 RETURNING *`,
      [userId, sender, idempotencyKey, status, htmlBody, currentId],
    );
    return result.rows[0];
  }

  async createAuditLog(
    client: PoolClient,
    organizationId: string,
    userId: string,
    deliveryId: string,
    originalDeliveryId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        organizationId,
        userId,
        'mail.resend',
        'email_delivery',
        deliveryId,
        JSON.stringify({ original_delivery_id: originalDeliveryId }),
      ],
    );
  }
}
