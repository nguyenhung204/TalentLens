import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type {
  HrMailFilter,
  HrMailRow,
  HrPageBounds,
  HrPageResult,
} from '../types/hr-views.types';
import { andAll, buildMailWhere } from './hr-sql-fragments';

/** Delivery columns without the heavy `body` / `html_body` (fetched via GET /mail/:id). */
const MAIL_COLUMNS = `d.id, d.organization_id, d.invite_id, d.campaign_id, d.candidate_id,
       d.recipient, d.sender, d.reply_to, d.subject, d.provider,
       d.provider_message_id, d.status, d.attempts, d.queued_at,
       d.processing_at, d.sent_at, d.delivered_at, d.failed_at,
       d.last_error, d.created_at, d.updated_at,
       cand.full_name AS candidate_name, c.title AS campaign_title`;

const MAIL_FROM = `FROM email_deliveries d
LEFT JOIN candidates cand ON cand.id = d.candidate_id
LEFT JOIN campaigns c ON c.id = d.campaign_id`;

/** Mail history of one organization (the legacy GET /mail spans every org of the user). */
@Injectable()
export class HrMailQueryRepository extends BaseRepository {
  async listPage(
    filter: HrMailFilter,
    bounds: HrPageBounds,
  ): Promise<HrPageResult<HrMailRow>> {
    const { where, values } = this.whereOf(filter);
    const total = await this.countWhere(where, values);
    const page = await this.query<HrMailRow>(
      `SELECT ${MAIL_COLUMNS}
       ${MAIL_FROM}
       WHERE ${where}
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, bounds.limit, bounds.offset],
    );
    return { items: page.rows, total };
  }

  /** Same COUNT as `listPage(...).total`. */
  async count(filter: HrMailFilter): Promise<number> {
    const { where, values } = this.whereOf(filter);
    return this.countWhere(where, values);
  }

  private whereOf(filter: HrMailFilter): { where: string; values: unknown[] } {
    const values: unknown[] = [filter.organizationId];
    const where = andAll([
      'd.organization_id = $1',
      ...buildMailWhere(filter, values),
    ]);
    return { where, values };
  }

  private async countWhere(where: string, values: unknown[]): Promise<number> {
    const result = await this.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n
       ${MAIL_FROM}
       WHERE ${where}`,
      values,
    );
    return result.rows[0]?.n ?? 0;
  }
}
