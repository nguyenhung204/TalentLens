import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  [key: string]: unknown;
}

export interface OrganizationWithRoleRow extends OrganizationRow {
  role: string;
}

/** Persistence boundary for organizations and organization_members. */
@Injectable()
export class OrganizationRepository extends BaseRepository {
  async create(
    client: PoolClient,
    input: { name: string; slug: string },
  ): Promise<OrganizationRow> {
    const result = await this.queryWith<OrganizationRow>(
      client,
      `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING *`,
      [input.name, input.slug],
    );
    return result.rows[0];
  }

  /** HR self-registration: organization carrying its corporate email domain. */
  async createWithEmailDomain(
    client: PoolClient,
    input: { name: string; slug: string; emailDomain: string },
  ): Promise<{ id: string }> {
    const result = await this.queryWith<{ id: string }>(
      client,
      `INSERT INTO organizations (name, slug, email_domain)
           VALUES ($1, $2, $3)
           RETURNING id`,
      [input.name, input.slug, input.emailDomain],
    );
    return result.rows[0];
  }

  async addOwner(
    client: PoolClient,
    orgId: string,
    userId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO organization_members (org_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
      [orgId, userId],
    );
  }

  async listForUser(userId: string): Promise<OrganizationWithRoleRow[]> {
    const result = await this.query<OrganizationWithRoleRow>(
      `SELECT o.*, om.role
       FROM organizations o
       JOIN organization_members om ON om.org_id = o.id
       WHERE om.user_id = $1 ORDER BY o.created_at DESC`,
      [userId],
    );
    return result.rows;
  }

  async findForUser(
    userId: string,
    orgId: string,
  ): Promise<OrganizationWithRoleRow | null> {
    return this.queryOne<OrganizationWithRoleRow>(
      `SELECT o.*, om.role
       FROM organizations o
       JOIN organization_members om ON om.org_id = o.id
       WHERE o.id = $1 AND om.user_id = $2`,
      [orgId, userId],
    );
  }

  async isOwner(orgId: string, userId: string): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM organization_members
       WHERE org_id = $1 AND user_id = $2 AND role = 'owner'`,
      [orgId, userId],
    );
    return !!row;
  }

  async isMember(orgId: string, userId: string): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM organization_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, userId],
    );
    return !!row;
  }

  async findEmailDomain(
    orgId: string,
  ): Promise<{ email_domain: string | null } | null> {
    return this.queryOne<{ email_domain: string | null }>(
      `SELECT email_domain FROM organizations WHERE id = $1`,
      [orgId],
    );
  }

  async upsertHrMember(orgId: string, userId: string): Promise<void> {
    await this.query(
      `INSERT INTO organization_members (org_id, user_id, role)
       VALUES ($1, $2, 'hr')
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'hr'`,
      [orgId, userId],
    );
  }
}
