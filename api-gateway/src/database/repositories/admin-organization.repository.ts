import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

/** One organization with its activity counts (admin console, E14/E15). */
export interface AdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  email_domain: string | null;
  created_at: Date;
  member_count: number;
  campaign_count: number;
  session_count: number;
  last_session_at: Date | null;
}

/** One member of an organization (E16). */
export interface AdminOrganizationMemberRow {
  user_id: string;
  email: string;
  full_name: string | null;
  org_role: string;
  roles: string[];
  disabled_at: Date | null;
  last_login_at: Date | null;
  joined_at: Date;
}

/**
 * Counts are correlated subqueries evaluated only for the rows of the
 * current page (pageSize ≤ 100), never for the whole table. Sessions belong
 * to an organization through their campaign.
 */
const COUNT_COLUMNS = (ref: string) => `
  (SELECT COUNT(*)::int FROM organization_members m WHERE m.org_id = ${ref}) AS member_count,
  (SELECT COUNT(*)::int FROM campaigns c WHERE c.organization_id = ${ref}) AS campaign_count,
  ss.session_count, ss.last_session_at`;

const SESSION_STATS = (ref: string) => `
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS session_count, MAX(s.created_at) AS last_session_at
      FROM interview_sessions s JOIN campaigns c ON c.id = s.campaign_id
     WHERE c.organization_id = ${ref}
  ) ss ON TRUE`;

/** Admin console: read-only organizations and their members (job 005, E14–E16). */
@Injectable()
export class AdminOrganizationRepository extends BaseRepository {
  async list(
    filter: { pattern?: string },
    page: { limit: number; offset: number },
  ): Promise<{ rows: AdminOrganizationRow[]; total: number }> {
    const result = await this.query<AdminOrganizationRow & { total: number }>(
      `WITH filtered AS (
         SELECT o.id, o.name, o.slug, o.email_domain, o.created_at
           FROM organizations o
          WHERE $1::text IS NULL
             OR o.name ILIKE $1 ESCAPE '\\'
             OR o.slug ILIKE $1 ESCAPE '\\'
             OR o.email_domain ILIKE $1 ESCAPE '\\')
       SELECT f.*, t.total, ${COUNT_COLUMNS('f.id')}
         FROM (SELECT COUNT(*)::int AS total FROM filtered) t
         LEFT JOIN LATERAL (
           SELECT * FROM filtered ORDER BY created_at DESC, id LIMIT $2 OFFSET $3
         ) f ON TRUE
         ${SESSION_STATS('f.id')}
        ORDER BY f.created_at DESC, f.id`,
      [filter.pattern ?? null, page.limit, page.offset],
    );
    const total = Number(result.rows[0]?.total ?? 0);
    // A page past the end yields one all-NULL row that still carries `total`.
    return { rows: result.rows.filter((row) => row.id !== null), total };
  }

  async findView(orgId: string): Promise<AdminOrganizationRow | null> {
    return this.queryOne<AdminOrganizationRow>(
      `SELECT o.id, o.name, o.slug, o.email_domain, o.created_at, ${COUNT_COLUMNS('o.id')}
         FROM organizations o
         ${SESSION_STATS('o.id')}
        WHERE o.id = $1`,
      [orgId],
    );
  }

  async listMembers(
    orgId: string,
    page: { limit: number; offset: number },
  ): Promise<{ rows: AdminOrganizationMemberRow[]; total: number }> {
    const result = await this.query<
      AdminOrganizationMemberRow & { total: number }
    >(
      `WITH filtered AS (
         SELECT m.user_id, u.email, p.full_name, m.role AS org_role, u.roles,
                u.disabled_at, u.last_login_at, m.created_at AS joined_at
           FROM organization_members m
           JOIN users u ON u.id = m.user_id
           LEFT JOIN profiles p ON p.user_id = u.id
          WHERE m.org_id = $1)
       SELECT f.*, t.total
         FROM (SELECT COUNT(*)::int AS total FROM filtered) t
         LEFT JOIN LATERAL (
           SELECT * FROM filtered ORDER BY joined_at, user_id LIMIT $2 OFFSET $3
         ) f ON TRUE
        ORDER BY f.joined_at, f.user_id`,
      [orgId, page.limit, page.offset],
    );
    const total = Number(result.rows[0]?.total ?? 0);
    return {
      rows: result.rows.filter((row) => row.user_id !== null),
      total,
    };
  }
}
