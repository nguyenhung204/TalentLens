import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface CandidateRow {
  id: string;
  organization_id: string;
  email: string;
  full_name: string;
  phone: string | null;
  created_at: Date;
}

export interface CampaignCandidateRow {
  id: string;
  campaign_id: string;
  candidate_id: string;
  cv_document_id: string | null;
  status: string;
  created_at: Date;
}

/**
 * CandidateRepository — candidates + campaign_candidates tables.
 */
@Injectable()
export class CandidateRepository extends BaseRepository {
  /** Upsert a candidate by org + email. Returns the candidate row. */
  async upsert(
    input: {
      organizationId: string;
      email: string;
      fullName: string;
      phone?: string | null;
    },
    client?: PoolClient,
  ): Promise<CandidateRow> {
    const sql = `
      INSERT INTO candidates (organization_id, email, full_name, phone)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (organization_id, email) DO UPDATE
      SET full_name = EXCLUDED.full_name,
          phone = COALESCE(EXCLUDED.phone, candidates.phone)
      RETURNING *`;
    const values = [
      input.organizationId,
      input.email,
      input.fullName,
      input.phone ?? null,
    ];
    const result = client
      ? await this.queryWith<CandidateRow>(client, sql, values)
      : await this.query<CandidateRow>(sql, values);
    return result.rows[0];
  }

  /** Link candidate to campaign (upsert). */
  async linkToCampaign(
    input: {
      campaignId: string;
      candidateId: string;
      cvDocumentId?: string | null;
    },
    client?: PoolClient,
  ): Promise<CampaignCandidateRow> {
    const sql = `
      INSERT INTO campaign_candidates (campaign_id, candidate_id, cv_document_id, status)
      VALUES ($1, $2, $3, 'PENDING')
      ON CONFLICT (campaign_id, candidate_id) DO UPDATE
      SET cv_document_id = COALESCE(EXCLUDED.cv_document_id, campaign_candidates.cv_document_id),
          status = 'PENDING'
      RETURNING *`;
    const values = [
      input.campaignId,
      input.candidateId,
      input.cvDocumentId ?? null,
    ];
    const result = client
      ? await this.queryWith<CampaignCandidateRow>(client, sql, values)
      : await this.query<CampaignCandidateRow>(sql, values);
    return result.rows[0];
  }

  /** Check if a candidate email already exists in a campaign. */
  async existsInCampaign(
    campaignId: string,
    email: string,
    excludeCandidateId?: string | null,
    client?: PoolClient,
  ): Promise<boolean> {
    const sql = `
      SELECT cc.id FROM campaign_candidates cc
      JOIN candidates c ON c.id = cc.candidate_id
      WHERE cc.campaign_id = $1 AND lower(c.email) = lower($2)
        AND ($3::uuid IS NULL OR cc.candidate_id <> $3)`;
    const values = [campaignId, email, excludeCandidateId ?? null];
    const row = client
      ? await this.queryOneWith(client, sql, values)
      : await this.queryOne(sql, values);
    return !!row;
  }

  /** True when a candidate with this email (case-insensitive) is in the campaign. */
  async hasEmailInCampaign(
    campaignId: string,
    email: string,
  ): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM candidates c
         JOIN campaign_candidates cc ON cc.candidate_id = c.id
         WHERE cc.campaign_id = $1 AND lower(c.email) = lower($2)`,
      [campaignId, email],
    );
    return !!row;
  }

  /** List all campaign_candidates for a campaign. */
  async findByCampaign(campaignId: string): Promise<CampaignCandidateRow[]> {
    const result = await this.query<CampaignCandidateRow>(
      `SELECT * FROM campaign_candidates WHERE campaign_id = $1 ORDER BY created_at DESC`,
      [campaignId],
    );
    return result.rows;
  }

  /** Remove candidate from campaign. */
  async removeFromCampaign(
    campaignId: string,
    candidateId: string,
    client?: PoolClient,
  ): Promise<void> {
    const sql =
      'DELETE FROM campaign_candidates WHERE campaign_id = $1 AND candidate_id = $2';
    if (client) {
      await this.queryWith(client, sql, [campaignId, candidateId]);
    } else {
      await this.query(sql, [campaignId, candidateId]);
    }
  }

  /** Same as upsert, but lets the database normalise the email with lower(). */
  async upsertLowercasingEmail(
    input: {
      organizationId: string;
      email: string;
      fullName: string;
      phone?: string | null;
    },
    client: PoolClient,
  ): Promise<CandidateRow> {
    const result = await this.queryWith<CandidateRow>(
      client,
      `INSERT INTO candidates (organization_id, email, full_name, phone)
         VALUES ($1, lower($2), $3, $4)
         ON CONFLICT (organization_id, email) DO UPDATE
         SET full_name = EXCLUDED.full_name, phone = COALESCE(EXCLUDED.phone, candidates.phone)
         RETURNING *`,
      [input.organizationId, input.email, input.fullName, input.phone ?? null],
    );
    return result.rows[0];
  }

  /**
   * Attach a candidate to a campaign (no CV), only while the campaign is not
   * expired at the database write boundary. Null when expired.
   */
  async attachToCampaignIfActive(
    client: PoolClient,
    campaignId: string,
    candidateId: string,
  ): Promise<CampaignCandidateRow | null> {
    return this.queryOneWith<CampaignCandidateRow>(
      client,
      `INSERT INTO campaign_candidates (campaign_id, candidate_id)
         SELECT $1, $2
         WHERE EXISTS (
           SELECT 1 FROM campaigns
           WHERE id = $1
             AND (expires_at IS NULL OR expires_at > clock_timestamp())
         )
         ON CONFLICT (campaign_id, candidate_id) DO UPDATE SET campaign_id = EXCLUDED.campaign_id
         RETURNING *`,
      [campaignId, candidateId],
    );
  }

  /**
   * Upsert a PENDING campaign link with an optional CV, only while the
   * campaign is not expired. Null when expired.
   */
  async linkToCampaignIfActive(
    client: PoolClient,
    input: {
      campaignId: string;
      candidateId: string;
      cvDocumentId: string | null;
    },
  ): Promise<{ campaign_id: string } | null> {
    return this.queryOneWith<{ campaign_id: string }>(
      client,
      `INSERT INTO campaign_candidates (campaign_id, candidate_id, cv_document_id, status)
         SELECT $1, $2, $3, 'PENDING'
         WHERE EXISTS (
           SELECT 1 FROM campaigns
           WHERE id = $1
             AND (expires_at IS NULL OR expires_at > clock_timestamp())
         )
         ON CONFLICT (campaign_id, candidate_id) DO UPDATE
         SET cv_document_id = COALESCE(EXCLUDED.cv_document_id, campaign_candidates.cv_document_id),
             status = 'PENDING'
         RETURNING campaign_id`,
      [input.campaignId, input.candidateId, input.cvDocumentId],
    );
  }

  async isInCampaign(
    campaignId: string,
    candidateId: string,
  ): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM campaign_candidates WHERE campaign_id = $1 AND candidate_id = $2`,
      [campaignId, candidateId],
    );
    return !!row;
  }

  /** Campaign roster with candidate, CV filename and latest invite. */
  async listRoster(
    campaignId: string,
    limit: number,
    offset: number,
  ): Promise<Record<string, unknown>[]> {
    const result = await this.query(
      `SELECT cc.*, c.email, c.full_name, c.phone, c.user_id,
              cv.original_filename AS cv_filename,
              i.id AS invite_id, i.token AS invite_token, i.status AS invite_status,
              i.session_id, i.expires_at AS invite_expires_at
       FROM campaign_candidates cc
       JOIN candidates c ON c.id = cc.candidate_id
       LEFT JOIN cv_documents cv ON cv.id = cc.cv_document_id
       LEFT JOIN LATERAL (
         SELECT id, token, status, session_id, expires_at FROM invites
         WHERE campaign_id = cc.campaign_id AND candidate_id = cc.candidate_id
         ORDER BY created_at DESC LIMIT 1
       ) i ON TRUE
       WHERE cc.campaign_id = $1
       ORDER BY c.created_at DESC, cc.candidate_id DESC
       LIMIT $2 OFFSET $3`,
      [campaignId, limit, offset],
    );
    return result.rows;
  }

  /** Row-lock the membership; true when the candidate is in the campaign. */
  async lockMembership(
    client: PoolClient,
    campaignId: string,
    candidateId: string,
  ): Promise<boolean> {
    const row = await this.queryOneWith(
      client,
      `SELECT 1 FROM campaign_candidates
         WHERE campaign_id = $1 AND candidate_id = $2
         FOR UPDATE`,
      [campaignId, candidateId],
    );
    return !!row;
  }

  async hasInProgressInvite(
    client: PoolClient,
    campaignId: string,
    candidateId: string,
  ): Promise<boolean> {
    const row = await this.queryOneWith(
      client,
      `SELECT 1 FROM invites
         WHERE campaign_id = $1 AND candidate_id = $2 AND status = 'IN_PROGRESS'
         LIMIT 1`,
      [campaignId, candidateId],
    );
    return !!row;
  }

  async deleteInvites(
    client: PoolClient,
    campaignId: string,
    candidateId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `DELETE FROM invites WHERE campaign_id = $1 AND candidate_id = $2`,
      [campaignId, candidateId],
    );
  }

  /**
   * Set the candidate's CV, but only when the candidate and the CV both belong
   * to `organizationId`. Null when no row matched.
   */
  async attachCvScopedToOrg(input: {
    campaignId: string;
    candidateId: string;
    cvDocumentId: string;
    organizationId: string;
  }): Promise<CampaignCandidateRow | null> {
    return this.queryOne<CampaignCandidateRow>(
      `UPDATE campaign_candidates cc
       SET cv_document_id = $1
       FROM candidates c, cv_documents cv
       WHERE cc.campaign_id = $2 AND cc.candidate_id = $3
         AND c.id = cc.candidate_id
         AND c.organization_id = $4
         AND cv.id = $1
         AND (cv.organization_id IS NULL OR cv.organization_id = $4)
       RETURNING cc.*`,
      [
        input.cvDocumentId,
        input.campaignId,
        input.candidateId,
        input.organizationId,
      ],
    );
  }

  /**
   * Row-lock the membership and read its current CV (with storage path).
   * Null when the candidate is not in the campaign.
   */
  async lockMembershipWithCv(
    client: PoolClient,
    campaignId: string,
    candidateId: string,
  ): Promise<{
    cv_document_id: string | null;
    minio_path: string | null;
  } | null> {
    return this.queryOneWith(
      client,
      `SELECT cc.cv_document_id, cv.minio_path
         FROM campaign_candidates cc
         LEFT JOIN cv_documents cv ON cv.id = cc.cv_document_id
         WHERE cc.campaign_id = $1 AND cc.candidate_id = $2
         FOR UPDATE OF cc`,
      [campaignId, candidateId],
    );
  }

  async setCv(
    client: PoolClient,
    campaignId: string,
    candidateId: string,
    cvDocumentId: string | null,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE campaign_candidates SET cv_document_id = $1
         WHERE campaign_id = $2 AND candidate_id = $3`,
      [cvDocumentId, campaignId, candidateId],
    );
  }
}
