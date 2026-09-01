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
}
