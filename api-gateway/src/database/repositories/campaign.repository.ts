import {
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface CampaignRow {
  id: string;
  organization_id: string;
  title: string;
  job_description_id: string | null;
  language_preference: string;
  status: string;
  expires_at: Date | null;
  screen_record_optional: boolean;
  created_by: string;
  created_at: Date;
}

/**
 * CampaignRepository — campaigns + organization_members access checks.
 */
@Injectable()
export class CampaignRepository extends BaseRepository {
  /** Assert user is a member of the organization. Throws ForbiddenException. */
  async assertOrgMember(userId: string, orgId: string): Promise<void> {
    const row = await this.queryOne(
      'SELECT 1 FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, userId],
    );
    if (!row) throw new ForbiddenException('Organization access denied');
  }

  /** Get campaign with org membership check. */
  async findScopedOrFail(
    userId: string,
    campaignId: string,
  ): Promise<CampaignRow> {
    const row = await this.queryOne<CampaignRow>(
      `SELECT c.* FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [campaignId, userId],
    );
    if (!row) throw new NotFoundException('Campaign not found');
    return row;
  }

  async create(
    input: {
      organizationId: string;
      title: string;
      jobDescriptionId?: string | null;
      languagePreference: string;
      expiresAt?: string | null;
      screenRecordOptional?: boolean;
      createdBy: string;
    },
    client?: PoolClient,
  ): Promise<CampaignRow> {
    const sql = `INSERT INTO campaigns
       (organization_id, title, job_description_id,
        language_preference, expires_at, screen_record_optional, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`;
    const values = [
      input.organizationId,
      input.title,
      input.jobDescriptionId ?? null,
      input.languagePreference,
      input.expiresAt ?? null,
      input.screenRecordOptional ?? true,
      input.createdBy,
    ];
    const result = client
      ? await this.queryWith<CampaignRow>(client, sql, values)
      : await this.query<CampaignRow>(sql, values);
    return result.rows[0];
  }

  async findByOrg(
    orgId: string,
    page: number = 1,
    pageSize: number = 10,
  ): Promise<{ items: CampaignRow[]; total: number }> {
    const limit = Math.max(1, pageSize);
    const offset = Math.max(0, (page - 1) * limit);

    const countResult = await this.query<{ count: string }>(
      'SELECT COUNT(*) FROM campaigns WHERE organization_id = $1',
      [orgId],
    );
    const total = parseInt(countResult.rows[0].count, 10);

    const result = await this.query<CampaignRow>(
      'SELECT * FROM campaigns WHERE organization_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3',
      [orgId, limit, offset],
    );

    return { items: result.rows, total };
  }

  async update(
    campaignId: string,
    fields: Partial<CampaignRow>,
  ): Promise<CampaignRow> {
    const result = await this.query<CampaignRow>(
      `UPDATE campaigns SET
       title = COALESCE($1, title),
       job_description_id = COALESCE($2, job_description_id),
       language_preference = COALESCE($3, language_preference),
       expires_at = COALESCE($4, expires_at),
       screen_record_optional = COALESCE($5, screen_record_optional)
       WHERE id = $6 RETURNING *`,
      [
        fields.title ?? null,
        fields.job_description_id ?? null,
        fields.language_preference ?? null,
        fields.expires_at ?? null,
        fields.screen_record_optional ?? null,
        campaignId,
      ],
    );
    return result.rows[0];
  }

  async delete(campaignId: string): Promise<void> {
    await this.query('DELETE FROM campaigns WHERE id = $1', [campaignId]);
  }

  async publish(campaignId: string): Promise<CampaignRow> {
    const result = await this.query<CampaignRow>(
      `UPDATE campaigns SET status = 'published' WHERE id = $1 RETURNING *`,
      [campaignId],
    );
    return result.rows[0];
  }

  async hasActiveInvites(campaignId: string): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM invites WHERE campaign_id = $1 AND status = 'IN_PROGRESS' LIMIT 1`,
      [campaignId],
    );
    return !!row;
  }

  async hasQuestions(campaignId: string): Promise<boolean> {
    const row = await this.queryOne(
      'SELECT 1 FROM campaign_questions WHERE campaign_id = $1 LIMIT 1',
      [campaignId],
    );
    return !!row;
  }

  /** True when the user belongs to the organization that owns the campaign. */
  async isOrgMemberOfCampaign(
    campaignId: string,
    userId: string,
  ): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [campaignId, userId],
    );
    return !!row;
  }

  /** Owning organization of a campaign; null when missing or unset. */
  async findOrganizationId(campaignId: string | null): Promise<string | null> {
    const row = await this.queryOne<{ organization_id: string | null }>(
      `SELECT organization_id FROM campaigns WHERE id = $1`,
      [campaignId ?? null],
    );
    return row?.organization_id ?? null;
  }
}
