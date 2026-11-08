import { PoolClient } from 'pg';
import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type {
  BulkAudienceCounts,
  BulkAudienceFilter,
  BulkAudienceSampleRow,
  BulkAudienceScopeValue,
  CampaignInOrgRow,
} from '../types/hr-views.types';
import {
  andAll,
  buildCandidateWhere,
  CAMPAIGN_OPEN_SQL,
  CANDIDATE_FROM,
  CANDIDATE_ORG_SCOPE_SQL,
  HAS_EMAIL_SQL,
  INVITE_EXPIRING_SQL,
  INVITE_MAILED_SQL,
  INVITE_PENDING_SQL,
  INVITE_SENDABLE_SQL,
} from './hr-sql-fragments';

/** Scope part of the in-transaction re-check (same predicates as the list's `mailed`). */
const SCOPE_RECHECK_SQL: Record<BulkAudienceScopeValue, string> = {
  all: '',
  not_mailed: ` AND NOT ${INVITE_MAILED_SQL}`,
  mailed: ` AND ${INVITE_MAILED_SQL}`,
  expiring: ` AND ${INVITE_EXPIRING_SQL}`,
};

/**
 * Who a campaign-wide invitation mail would reach. The eligible predicate is
 * the one behind `GET /hr/candidates?invite=sendable&mailed=<scope>`, so the
 * preview count equals that list's total.
 */
@Injectable()
export class BulkAudienceRepository extends BaseRepository {
  async findCampaignInOrg(
    organizationId: string,
    campaignId: string,
  ): Promise<CampaignInOrgRow | null> {
    return this.queryOne<CampaignInOrgRow>(
      `SELECT id, status, expires_at FROM campaigns
       WHERE id = $1 AND organization_id = $2`,
      [campaignId, organizationId],
    );
  }

  async summarize(filter: BulkAudienceFilter): Promise<BulkAudienceCounts> {
    const { base, eligible, values } = this.predicates(filter);
    const result = await this.query<BulkAudienceCounts>(
      `SELECT (COUNT(*) FILTER (WHERE ${eligible}))::int AS eligible,
              (COUNT(*) FILTER (WHERE inv.id IS NULL))::int AS no_invite,
              (COUNT(*) FILTER (WHERE inv.status IN ('IN_PROGRESS', 'COMPLETED')))::int AS not_pending,
              (COUNT(*) FILTER (WHERE inv.status = 'EXPIRED'
                 OR (inv.status = 'PENDING' AND inv.expires_at <= $2::timestamptz)))::int AS expired,
              (COUNT(*) FILTER (WHERE inv.status = 'REVOKED'))::int AS revoked,
              (COUNT(*) FILTER (WHERE ${INVITE_SENDABLE_SQL} AND ${INVITE_MAILED_SQL}))::int AS mailed,
              (COUNT(*) FILTER (WHERE ${INVITE_PENDING_SQL} AND ${CAMPAIGN_OPEN_SQL}
                 AND NOT ${HAS_EMAIL_SQL}))::int AS missing_email,
              (COUNT(*) FILTER (WHERE ${INVITE_PENDING_SQL} AND NOT ${CAMPAIGN_OPEN_SQL}))::int AS campaign_closed
       ${CANDIDATE_FROM}
       WHERE ${base}`,
      values,
    );
    return result.rows[0];
  }

  /** Up to `limit` eligible recipients, newest campaign candidates first. */
  async sample(
    filter: BulkAudienceFilter,
    limit: number,
  ): Promise<BulkAudienceSampleRow[]> {
    const { base, eligible, values } = this.predicates(filter);
    const result = await this.query<BulkAudienceSampleRow>(
      `SELECT cand.id AS candidate_id, cand.full_name, cand.email, inv.id AS invite_id
       ${CANDIDATE_FROM}
       WHERE ${base} AND ${eligible}
       ORDER BY cc.created_at DESC, cc.id DESC
       LIMIT $${values.length + 1}`,
      [...values, limit],
    );
    return result.rows;
  }

  /** Invite ids of the eligible recipients (call with max + 1 to detect overflow). */
  async resolveInviteIds(
    filter: BulkAudienceFilter,
    limit: number,
  ): Promise<string[]> {
    const { base, eligible, values } = this.predicates(filter);
    const result = await this.query<{ invite_id: string }>(
      `SELECT inv.id AS invite_id
       ${CANDIDATE_FROM}
       WHERE ${base} AND ${eligible}
       ORDER BY cc.created_at DESC, cc.id DESC
       LIMIT $${values.length + 1}`,
      [...values, limit],
    );
    return result.rows.map((r) => r.invite_id);
  }

  /**
   * Re-check inside the send transaction: pending, unexpired, open campaign,
   * has email, still in `scope`. The invite row is locked first (FOR UPDATE)
   * so a concurrent send of the same invite waits for this one to commit; the
   * check runs as a separate statement, so after the wait it sees the other
   * transaction's delivery (READ COMMITTED takes a new snapshot per statement).
   */
  async isSendable(
    client: PoolClient,
    inviteId: string,
    now: Date,
    scope: BulkAudienceScopeValue = 'all',
  ): Promise<boolean> {
    await this.queryWith(
      client,
      'SELECT id FROM invites WHERE id = $1 FOR UPDATE',
      [inviteId],
    );
    const row = await this.queryOneWith<{ ok: boolean }>(
      client,
      `SELECT TRUE AS ok
       FROM invites inv
       JOIN campaigns c ON c.id = inv.campaign_id
       JOIN candidates cand ON cand.id = inv.candidate_id
       WHERE inv.id = $1 AND ${INVITE_SENDABLE_SQL}${SCOPE_RECHECK_SQL[scope]}`,
      [inviteId, now],
    );
    return row?.ok === true;
  }

  private predicates(filter: BulkAudienceFilter): {
    base: string;
    eligible: string;
    values: unknown[];
  } {
    const values: unknown[] = [filter.organizationId, filter.now];
    values.push(filter.campaignId);
    const campaign = `cc.campaign_id = $${values.length}`;
    const search = buildCandidateWhere(
      {
        stage: 'all',
        invite: null,
        mailed: 'all',
        fit: [],
        q: filter.q,
        now: filter.now,
      },
      values,
    );
    const eligible = andAll(
      buildCandidateWhere(
        {
          stage: 'all',
          invite: 'sendable',
          mailed: filter.mailed,
          fit: [],
          q: null,
          now: filter.now,
        },
        values,
      ),
    );
    return {
      base: andAll([CANDIDATE_ORG_SCOPE_SQL, campaign, ...search]),
      eligible: `(${eligible})`,
      values,
    };
  }
}
