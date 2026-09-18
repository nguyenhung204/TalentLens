import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import type {
  CampaignMail,
  MailContent,
  MailCustomTemplate,
  MailDesignVersion,
  OrganizationMailDesign,
  SystemMailTemplate,
} from '../../mail/mail-authoring.types';

@Injectable()
export class MailAuthoringRepository extends BaseRepository {
  async isOrganizationMember(
    userId: string,
    organizationId: string,
  ): Promise<boolean> {
    return Boolean(
      await this.queryOne(
        'SELECT 1 FROM organization_members WHERE user_id = $1 AND org_id = $2',
        [userId, organizationId],
      ),
    );
  }

  getCampaignAiContext(
    userId: string,
    campaignId: string,
  ): Promise<{ title: string; organization_name: string } | null> {
    return this.queryOne<{ title: string; organization_name: string }>(
      `SELECT c.title, o.name AS organization_name FROM campaigns c
       JOIN organizations o ON o.id = c.organization_id
       JOIN organization_members om ON om.org_id = c.organization_id AND om.user_id = $1
       WHERE c.id = $2`,
      [userId, campaignId],
    );
  }

  getCampaignOrganization(
    userId: string,
    campaignId: string,
  ): Promise<{ organization_id: string } | null> {
    return this.queryOne<{ organization_id: string }>(
      `SELECT c.organization_id FROM campaigns c JOIN organization_members om ON om.org_id = c.organization_id AND om.user_id = $1 WHERE c.id = $2`,
      [userId, campaignId],
    );
  }

  listReleasedDesigns(): Promise<MailDesignVersion[]> {
    return this.query<MailDesignVersion>(
      `SELECT v.id, v.design_id, d.name AS design_name, v.version_number, v.html, v.style,
              d.language, v.status, v.released_at, v.created_at
       FROM mail_design_versions v JOIN mail_designs d ON d.id = v.design_id
       WHERE v.status = 'RELEASED' ORDER BY v.released_at DESC`,
    ).then((result) => result.rows);
  }

  listSystemTemplates(): Promise<SystemMailTemplate[]> {
    return this.query<SystemMailTemplate>(
      `SELECT st.id, st.name, st.language, st.design_version_id, dv.html AS design_html,
              st.content_snapshot, st.released_at
       FROM system_mail_templates st
       JOIN mail_design_versions dv ON dv.id = st.design_version_id
       WHERE dv.status = 'RELEASED'
       ORDER BY st.released_at DESC`,
    ).then((result) => result.rows);
  }

  listAdminDesigns(): Promise<MailDesignVersion[]> {
    return this.query<MailDesignVersion>(
      `SELECT v.id, v.design_id, d.name AS design_name, v.version_number, v.html, v.style,
              d.language, v.status, v.released_at, v.created_at
       FROM mail_design_versions v JOIN mail_designs d ON d.id = v.design_id
       ORDER BY d.created_at DESC, v.version_number DESC`,
    ).then((result) => result.rows);
  }

  async createDesignDraft(
    client: PoolClient,
    input: {
      name: string;
      language: string;
      html: string;
      style: string;
      userId: string;
    },
  ): Promise<MailDesignVersion> {
    const result = await this.queryWith<MailDesignVersion>(
      client,
      `WITH design AS (
         INSERT INTO mail_designs (name, language, created_by) VALUES ($1,$2,$5) RETURNING id, name, language
       ), version AS (
         INSERT INTO mail_design_versions (design_id, version_number, html, style, created_by)
         SELECT id, 1, $3, $4, $5 FROM design
         RETURNING *
       )
       SELECT version.id, version.design_id, design.name AS design_name, version.version_number,
              version.html, version.style, design.language, version.status, version.released_at, version.created_at
       FROM version JOIN design ON design.id = version.design_id`,
      [input.name, input.language, input.html, input.style, input.userId],
    );
    return result.rows[0];
  }

  async createDraftVersion(
    client: PoolClient,
    designId: string,
    userId: string,
  ): Promise<MailDesignVersion | null> {
    const result = await this.queryWith<MailDesignVersion>(
      client,
      `WITH source AS (
         SELECT v.*, d.name AS design_name, d.language FROM mail_design_versions v
         JOIN mail_designs d ON d.id = v.design_id WHERE v.design_id = $1
         ORDER BY v.version_number DESC LIMIT 1
       ), next_version AS (
         INSERT INTO mail_design_versions (design_id, version_number, html, style, created_by)
         SELECT design_id, version_number + 1, html, style, $2 FROM source RETURNING *
       )
       SELECT n.id, n.design_id, s.design_name, n.version_number, n.html, n.style,
              s.language, n.status, n.released_at, n.created_at FROM next_version n CROSS JOIN source s`,
      [designId, userId],
    );
    return result.rows[0] ?? null;
  }

  async updateDraft(
    client: PoolClient,
    versionId: string,
    fields: { name?: string; html?: string; style?: string },
  ): Promise<MailDesignVersion | null> {
    const result = await this.queryWith<MailDesignVersion>(
      client,
      `WITH updated AS (
         UPDATE mail_design_versions v SET html = COALESCE($2, v.html), style = COALESCE($3, v.style)
         WHERE v.id = $1 AND v.status = 'DRAFT' RETURNING v.*
       ), renamed AS (
         UPDATE mail_designs d SET name = COALESCE($4, d.name) FROM updated u WHERE d.id = u.design_id RETURNING d.*
       )
       SELECT u.id, u.design_id, d.name AS design_name, u.version_number, u.html, u.style,
              d.language, u.status, u.released_at, u.created_at FROM updated u JOIN mail_designs d ON d.id = u.design_id`,
      [
        versionId,
        fields.html ?? null,
        fields.style ?? null,
        fields.name ?? null,
      ],
    );
    return result.rows[0] ?? null;
  }

  async releaseVersion(
    client: PoolClient,
    versionId: string,
  ): Promise<MailDesignVersion | null> {
    const result = await this.queryWith<MailDesignVersion>(
      client,
      `UPDATE mail_design_versions v SET status = 'RELEASED', released_at = NOW()
       FROM mail_designs d WHERE v.id = $1 AND v.design_id = d.id AND v.status = 'DRAFT'
       RETURNING v.id, v.design_id, d.name AS design_name, v.version_number, v.html, v.style,
                 d.language, v.status, v.released_at, v.created_at`,
      [versionId],
    );
    return result.rows[0] ?? null;
  }

  listOrganizationDesigns(userId: string): Promise<OrganizationMailDesign[]> {
    return this.query<OrganizationMailDesign>(
      `SELECT od.* FROM organization_mail_designs od
       JOIN organization_members om ON om.org_id = od.organization_id AND om.user_id = $1
       ORDER BY od.created_at DESC`,
      [userId],
    ).then((result) => result.rows);
  }

  async createOrganizationDesign(
    client: PoolClient,
    input: Omit<OrganizationMailDesign, 'id' | 'created_at'> & {
      userId: string;
    },
  ): Promise<OrganizationMailDesign> {
    const result = await this.queryWith<OrganizationMailDesign>(
      client,
      `INSERT INTO organization_mail_designs (organization_id, name, language, source, html, style, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        input.organization_id,
        input.name,
        input.language,
        input.source,
        input.html,
        input.style,
        input.userId,
      ],
    );
    return result.rows[0];
  }

  listCustomTemplates(userId: string): Promise<MailCustomTemplate[]> {
    return this.query<MailCustomTemplate>(
      `SELECT ct.* FROM mail_custom_templates ct
       JOIN organization_members om ON om.org_id = ct.organization_id AND om.user_id = $1
       ORDER BY ct.updated_at DESC`,
      [userId],
    ).then((result) => result.rows);
  }

  async createCustomTemplate(
    client: PoolClient,
    input: {
      organizationId: string;
      name: string;
      language: string;
      html: string;
      content: MailContent;
      designVersionId?: string;
      organizationDesignId?: string;
      userId: string;
    },
  ): Promise<MailCustomTemplate> {
    const result = await this.queryWith<MailCustomTemplate>(
      client,
      `INSERT INTO mail_custom_templates (organization_id, name, language, design_html_snapshot, content_snapshot, source_design_version_id, source_organization_design_id, created_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING *`,
      [
        input.organizationId,
        input.name,
        input.language,
        input.html,
        JSON.stringify(input.content),
        input.designVersionId ?? null,
        input.organizationDesignId ?? null,
        input.userId,
      ],
    );
    return result.rows[0];
  }

  async updateCustomTemplate(
    client: PoolClient,
    userId: string,
    id: string,
    input: { name?: string; html?: string; content?: MailContent },
  ): Promise<MailCustomTemplate | null> {
    const result = await this.queryWith<MailCustomTemplate>(
      client,
      `UPDATE mail_custom_templates ct SET name = COALESCE($3, ct.name), design_html_snapshot = COALESCE($4, ct.design_html_snapshot),
          content_snapshot = COALESCE($5::jsonb, ct.content_snapshot), updated_at = NOW()
       FROM organization_members om WHERE ct.id = $1 AND om.org_id = ct.organization_id AND om.user_id = $2 RETURNING ct.*`,
      [
        id,
        userId,
        input.name ?? null,
        input.html ?? null,
        input.content ? JSON.stringify(input.content) : null,
      ],
    );
    return result.rows[0] ?? null;
  }

  async attachCampaignMail(
    client: PoolClient,
    input: {
      campaignId: string;
      userId: string;
      html: string;
      content: MailContent;
      designVersionId?: string;
      organizationDesignId?: string;
      customTemplateId?: string;
    },
  ): Promise<CampaignMail | null> {
    const result = await this.queryWith<CampaignMail>(
      client,
      `INSERT INTO campaign_mails (campaign_id, organization_id, design_html_snapshot, content_snapshot, source_design_version_id, source_organization_design_id, source_custom_template_id, attached_by)
       SELECT c.id, c.organization_id, $3, $4::jsonb, $5, $6, $7, $2 FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id AND om.user_id = $2
       WHERE c.id = $1
       ON CONFLICT (campaign_id) DO UPDATE SET design_html_snapshot = EXCLUDED.design_html_snapshot,
           content_snapshot = EXCLUDED.content_snapshot, source_design_version_id = EXCLUDED.source_design_version_id,
           source_organization_design_id = EXCLUDED.source_organization_design_id, source_custom_template_id = EXCLUDED.source_custom_template_id,
           attached_by = EXCLUDED.attached_by, updated_at = NOW()
       RETURNING *`,
      [
        input.campaignId,
        input.userId,
        input.html,
        JSON.stringify(input.content),
        input.designVersionId ?? null,
        input.organizationDesignId ?? null,
        input.customTemplateId ?? null,
      ],
    );
    return result.rows[0] ?? null;
  }

  findCampaignMail(
    userId: string,
    campaignId: string,
  ): Promise<CampaignMail | null> {
    return this.queryOne<CampaignMail>(
      `SELECT cm.* FROM campaign_mails cm JOIN organization_members om ON om.org_id = cm.organization_id AND om.user_id = $1 WHERE cm.campaign_id = $2`,
      [userId, campaignId],
    );
  }

  findReleasedDesign(id: string): Promise<MailDesignVersion | null> {
    return this.queryOne<MailDesignVersion>(
      `SELECT v.id, v.design_id, d.name AS design_name, v.version_number, v.html, v.style, d.language, v.status, v.released_at, v.created_at
       FROM mail_design_versions v JOIN mail_designs d ON d.id = v.design_id WHERE v.id = $1 AND v.status = 'RELEASED'`,
      [id],
    );
  }

  findOrganizationDesign(
    userId: string,
    id: string,
  ): Promise<OrganizationMailDesign | null> {
    return this.queryOne<OrganizationMailDesign>(
      `SELECT od.* FROM organization_mail_designs od JOIN organization_members om ON om.org_id = od.organization_id AND om.user_id = $1 WHERE od.id = $2`,
      [userId, id],
    );
  }

  findCustomTemplate(
    userId: string,
    id: string,
  ): Promise<MailCustomTemplate | null> {
    return this.queryOne<MailCustomTemplate>(
      `SELECT ct.* FROM mail_custom_templates ct JOIN organization_members om ON om.org_id = ct.organization_id AND om.user_id = $1 WHERE ct.id = $2`,
      [userId, id],
    );
  }
}
