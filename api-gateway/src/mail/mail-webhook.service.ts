import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseService } from '../database';
import { MAIL_STATUS, MailStatus } from './mail.types';

type WebhookHeaders = Record<string, string | string[] | undefined>;
type WebhookStatus = Extract<
  MailStatus,
  'SENT' | 'DELIVERED' | 'BOUNCED' | 'COMPLAINED'
>;

const RESEND_EVENT_STATUS: Readonly<Record<string, WebhookStatus>> = {
  'email.sent': MAIL_STATUS.SENT,
  'email.delivered': MAIL_STATUS.DELIVERED,
  'email.bounced': MAIL_STATUS.BOUNCED,
  'email.complained': MAIL_STATUS.COMPLAINED,
};

/** Svix replay window: signed timestamps further than this from now are refused. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

const FINAL_STATUSES: readonly MailStatus[] = [
  MAIL_STATUS.DELIVERED,
  MAIL_STATUS.BOUNCED,
  MAIL_STATUS.COMPLAINED,
];

/**
 * Statuses a delivery may be in for a webhook to move it to `next`.
 *
 * Webhooks arrive out of order (Resend may send `email.sent` after
 * `email.delivered`), so a late, less-final event must never downgrade a
 * final state. A bounce or spam complaint, however, legitimately follows
 * DELIVERED — a complaint can only happen after delivery — so
 * DELIVERED -> BOUNCED / COMPLAINED is allowed. Re-applying the same status
 * is an idempotent touch.
 */
export function statusesThatMayBecome(next: WebhookStatus): MailStatus[] {
  const allowed = Object.values(MAIL_STATUS).filter(
    (status) => !FINAL_STATUSES.includes(status) || status === next,
  );
  if (next === MAIL_STATUS.BOUNCED || next === MAIL_STATUS.COMPLAINED) {
    allowed.push(MAIL_STATUS.DELIVERED);
  }
  return allowed;
}

/** Resend (Svix-signed) delivery webhooks → email_deliveries status. */
@Injectable()
export class MailWebhookService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  async receiveResendWebhook(
    headers: WebhookHeaders,
    rawBody: Buffer,
  ): Promise<void> {
    this.verifySignature(headers, rawBody);
    const payload = JSON.parse(rawBody.toString('utf8')) as {
      type?: string;
      data?: { email_id?: string };
    };
    const eventType = payload.type ?? '';
    const messageId = payload.data?.email_id;
    const eventId = header(headers, 'svix-id');
    if (!eventType || !messageId || !eventId)
      throw new BadRequestException('Invalid Resend webhook payload');
    const inserted = await this.db.query<{ id: string }>(
      `INSERT INTO email_webhook_events (provider, provider_event_id, event_type, provider_message_id, payload)
       VALUES ('resend', $1, $2, $3, $4::jsonb) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`,
      [eventId, eventType, messageId, rawBody.toString('utf8')],
    );
    if (!inserted.rows[0]) return;
    const status = RESEND_EVENT_STATUS[eventType];
    if (!status) return;
    await this.db.query(
      `UPDATE email_deliveries SET status = $2, delivered_at = CASE WHEN $2 = 'DELIVERED' THEN NOW() ELSE delivered_at END,
      failed_at = CASE WHEN $2 IN ('BOUNCED', 'COMPLAINED') THEN NOW() ELSE failed_at END, updated_at = NOW()
      WHERE provider = 'resend' AND provider_message_id = $1
        AND status = ANY($3::text[])`,
      [messageId, status, statusesThatMayBecome(status)],
    );
  }

  private verifySignature(headers: WebhookHeaders, rawBody: Buffer): void {
    const secret = this.config.get<string>('RESEND_WEBHOOK_SECRET');
    const id = header(headers, 'svix-id');
    const timestamp = header(headers, 'svix-timestamp');
    const signature = header(headers, 'svix-signature');
    if (!secret || !id || !timestamp || !signature)
      throw new BadRequestException('Invalid Resend webhook signature');
    if (!isWithinTolerance(timestamp))
      throw new BadRequestException('Resend webhook timestamp out of range');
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
}

function isWithinTolerance(timestamp: string): boolean {
  if (!/^\d+$/.test(timestamp)) return false;
  const skewSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  return skewSeconds <= WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;
}

function header(headers: WebhookHeaders, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}
