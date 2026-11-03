import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

export interface MailDeliveryJobRow {
  id: string;
  idempotency_key: string;
  sender: string;
  recipient: string;
  reply_to: string | null;
  subject: string;
  body: string;
  html_body: string | null;
}

export interface MailDeliveryStatsRow {
  sent: string;
  delivered: string;
  failed: string;
  bounced: string;
  oldest_queued: string | null;
}

/**
 * Persistence boundary for email_deliveries as seen by the delivery worker,
 * the Resend webhook and the operator monitor (plus its worker heartbeat).
 */
@Injectable()
export class MailDeliveryRepository extends BaseRepository {
  /**
   * Take a delivery for sending (QUEUED / RETRY_WAIT, or PROCESSING stuck
   * for over 5 minutes). Null when another worker already owns it or it is
   * terminal.
   */
  async claimForProcessing(
    deliveryId: string,
  ): Promise<MailDeliveryJobRow | null> {
    return this.queryOne<MailDeliveryJobRow>(
      "UPDATE email_deliveries SET status = 'PROCESSING', processing_at = NOW(), attempts = attempts + 1, updated_at = NOW() WHERE id = $1 AND (status IN ('QUEUED', 'RETRY_WAIT') OR (status = 'PROCESSING' AND processing_at < NOW() - INTERVAL '5 minutes')) RETURNING id, idempotency_key, sender, recipient, reply_to, subject, body, html_body",
      [deliveryId],
    );
  }

  async markSent(
    deliveryId: string,
    providerMessageId: string | null,
  ): Promise<void> {
    await this.query(
      "UPDATE email_deliveries SET status = 'SENT', provider_message_id = $2, sent_at = NOW(), updated_at = NOW(), last_error = NULL WHERE id = $1",
      [deliveryId, providerMessageId],
    );
  }

  /**
   * Record a failed attempt on the delivery. Retryable -> RETRY_WAIT,
   * otherwise FAILED (failed_at stamped).
   */
  async markFailure(
    deliveryId: string,
    message: string,
    retryable: boolean,
  ): Promise<void> {
    const deliveryStatus = retryable ? 'RETRY_WAIT' : 'FAILED';
    // Keep the status values in the SQL literal.  PostgreSQL can otherwise
    // infer conflicting types for the same parameter when it is assigned to a
    // VARCHAR column and also compared in a CASE expression.  A failed error
    // update used to leave the delivery stuck in PROCESSING indefinitely.
    const failedAt = retryable ? 'failed_at' : 'NOW()';
    await this.query(
      `UPDATE email_deliveries SET status = '${deliveryStatus}', last_error = $2,
       failed_at = ${failedAt}, updated_at = NOW() WHERE id = $1`,
      [deliveryId, message],
    );
  }

  /**
   * Apply a Resend webhook status, never downgrading a final state.
   * `$2` is cast to text everywhere: without it PostgreSQL deduces both
   * varchar (column assignment) and text (CASE comparison) for the parameter
   * and fails with "inconsistent types deduced for parameter $2".
   */
  async applyWebhookStatus(
    providerMessageId: string,
    status: string,
    allowedCurrentStatuses: string[],
  ): Promise<void> {
    await this.query(
      `UPDATE email_deliveries SET status = $2::text, delivered_at = CASE WHEN $2::text = 'DELIVERED' THEN NOW() ELSE delivered_at END,
      failed_at = CASE WHEN $2::text IN ('BOUNCED', 'COMPLAINED') THEN NOW() ELSE failed_at END, updated_at = NOW()
      WHERE provider = 'resend' AND provider_message_id = $1
        AND status = ANY($3::text[])`,
      [providerMessageId, status, allowedCurrentStatuses],
    );
  }

  /**
   * Store a webhook event once. Returns true when it was new, false when the
   * (provider, provider_event_id) pair was already received.
   */
  async insertWebhookEvent(
    providerEventId: string,
    eventType: string,
    providerMessageId: string,
    rawPayload: string,
  ): Promise<boolean> {
    const inserted = await this.query<{ id: string }>(
      `INSERT INTO email_webhook_events (provider, provider_event_id, event_type, provider_message_id, payload)
       VALUES ('resend', $1, $2, $3, $4::jsonb) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`,
      [providerEventId, eventType, providerMessageId, rawPayload],
    );
    return Boolean(inserted.rows[0]);
  }

  async deliveryStats(): Promise<MailDeliveryStatsRow | undefined> {
    const result = await this.query<MailDeliveryStatsRow>(
      "SELECT COUNT(*) FILTER (WHERE status = 'SENT')::text AS sent, COUNT(*) FILTER (WHERE status = 'DELIVERED')::text AS delivered, COUNT(*) FILTER (WHERE status = 'FAILED')::text AS failed, COUNT(*) FILTER (WHERE status = 'BOUNCED')::text AS bounced, MIN(queued_at) FILTER (WHERE status IN ('QUEUED', 'PROCESSING', 'RETRY_WAIT'))::text AS oldest_queued FROM email_deliveries",
    );
    return result.rows[0];
  }

  /** True when a mail worker reported a heartbeat in the last 30 seconds. */
  async isWorkerOnline(): Promise<boolean | undefined> {
    const result = await this.query<{ online: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM mail_worker_heartbeats WHERE last_seen_at > NOW() - INTERVAL '30 seconds') AS online",
    );
    return result.rows[0]?.online;
  }

  async recordWorkerHeartbeat(
    workerId: string,
    metadataJson: string,
  ): Promise<void> {
    await this.query(
      'INSERT INTO mail_worker_heartbeats (worker_id, metadata) VALUES ($1, $2::jsonb) ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = NOW(), metadata = EXCLUDED.metadata',
      [workerId, metadataJson],
    );
  }
}
