import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface ClaimedMailOutboxRow {
  id: string;
  delivery_id: string;
  attempts: number;
  locked_at: Date;
  previous_status: string;
}

/** Persistence boundary for the mail_outbox relay table. */
@Injectable()
export class MailOutboxRepository extends BaseRepository {
  /**
   * Claim due rows (FOR UPDATE SKIP LOCKED). Rows stuck in ENQUEUED longer
   * than `staleEnqueuedMinutes` are reclaimed. Run inside a short
   * transaction owned by the caller.
   */
  async claimDue(
    client: PoolClient,
    staleEnqueuedMinutes: number,
  ): Promise<ClaimedMailOutboxRow[]> {
    const result = await this.queryWith<ClaimedMailOutboxRow>(
      client,
      `WITH due AS (
           SELECT id, status AS previous_status
           FROM mail_outbox
           WHERE (status IN ('PENDING', 'FAILED') AND available_at <= NOW())
              OR (status = 'ENQUEUED'
                  AND locked_at < NOW() - ($1 * INTERVAL '1 minute'))
           ORDER BY created_at ASC
           LIMIT 50
           FOR UPDATE SKIP LOCKED
         )
         UPDATE mail_outbox m
         SET status = 'ENQUEUED', locked_at = NOW(), updated_at = NOW()
         FROM due
         WHERE m.id = due.id
         RETURNING m.id, m.delivery_id, m.attempts, m.locked_at,
                   due.previous_status`,
      [staleEnqueuedMinutes],
    );
    return result.rows;
  }

  /** The queue refused the job: retry the row in 5 seconds. */
  async markEnqueueFailed(id: string, errorMessage: string): Promise<void> {
    await this.query(
      `UPDATE mail_outbox
           SET status = 'FAILED', last_error = $2, available_at = NOW() + INTERVAL '5 seconds', updated_at = NOW()
           WHERE id = $1`,
      [id, errorMessage],
    );
  }

  async markDone(deliveryId: string): Promise<void> {
    await this.query(
      "UPDATE mail_outbox SET status = 'DONE', updated_at = NOW() WHERE delivery_id = $1",
      [deliveryId],
    );
  }

  /**
   * A re-enqueued job whose delivery already reached a terminal state must
   * close its ENQUEUED outbox row, otherwise the relay's stale-ENQUEUED
   * reclaim would loop on it forever.
   */
  async settleIfDeliveryTerminal(deliveryId: string): Promise<void> {
    await this.query(
      `UPDATE mail_outbox SET status = 'DONE', updated_at = NOW()
       WHERE delivery_id = $1 AND status = 'ENQUEUED'
         AND EXISTS (
           SELECT 1 FROM email_deliveries
           WHERE id = $1
             AND status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED')
         )`,
      [deliveryId],
    );
  }

  /**
   * Record a failed delivery attempt on the outbox row. Retryable -> FAILED
   * with exponential backoff (relay picks it up again); otherwise DONE.
   */
  async markDeliveryFailure(
    deliveryId: string,
    message: string,
    retryable: boolean,
  ): Promise<void> {
    const outboxStatus = retryable ? 'FAILED' : 'DONE';
    const availableAt = retryable
      ? "NOW() + (LEAST(300, POWER(2, attempts + 1) * 5) * INTERVAL '1 second')"
      : 'available_at';
    await this.query(
      `UPDATE mail_outbox SET status = '${outboxStatus}', last_error = $2,
       attempts = attempts + 1, available_at = ${availableAt}, updated_at = NOW()
       WHERE delivery_id = $1`,
      [deliveryId, message],
    );
  }
}
