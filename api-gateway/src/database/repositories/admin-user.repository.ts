import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

/** One row of the admin user list / detail (`organizations` = first 3 by join date). */
export interface AdminUserRow {
  id: string;
  email: string;
  full_name: string | null;
  roles: string[];
  disabled_at: Date | null;
  disabled_reason: string | null;
  last_login_at: Date | null;
  created_at: Date;
  organizations: Array<{ id: string; name: string; role: string }> | null;
  organization_count: number;
}

/** Locked target of a role change / lock / unlock. */
export interface AdminUserLockRow {
  id: string;
  roles: string[];
  disabled_at: Date | null;
}

export interface AdminUserFilter {
  /** ILIKE pattern, already escaped and wrapped in `%` by the caller. */
  pattern?: string;
  role?: string;
  status?: 'active' | 'disabled';
}

const ORG_PREVIEW_LIMIT = 3;

/** Projection shared by the list and the detail (`u` = users, `p` = profiles). */
const VIEW_COLUMNS = `
  u.id, u.email, p.full_name, u.roles, u.disabled_at, u.disabled_reason,
  u.last_login_at, u.created_at`;

const ORG_COLUMNS = (ref: string) => `
  (SELECT COALESCE(json_agg(json_build_object('id', x.id, 'name', x.name, 'role', x.role)
                            ORDER BY x.joined_at, x.id), '[]'::json)
     FROM (SELECT o.id, o.name, m.role, m.created_at AS joined_at
             FROM organization_members m JOIN organizations o ON o.id = m.org_id
            WHERE m.user_id = ${ref}
            ORDER BY m.created_at, o.id
            LIMIT ${ORG_PREVIEW_LIMIT}) x) AS organizations,
  (SELECT COUNT(*)::int FROM organization_members m WHERE m.user_id = ${ref}) AS organization_count`;

/**
 * Admin console: users, roles and account lock (job 005, E9–E13). Write
 * methods take the caller's transaction client; the "active admins" lock is
 * the serialisation point that keeps at least one active admin (I4).
 */
@Injectable()
export class AdminUserRepository extends BaseRepository {
  async list(
    filter: AdminUserFilter,
    page: { limit: number; offset: number },
  ): Promise<{ rows: AdminUserRow[]; total: number }> {
    const result = await this.query<AdminUserRow & { total: number }>(
      `WITH filtered AS (
         SELECT ${VIEW_COLUMNS}
           FROM users u LEFT JOIN profiles p ON p.user_id = u.id
          WHERE ($1::text IS NULL OR u.email ILIKE $1 ESCAPE '\\' OR p.full_name ILIKE $1 ESCAPE '\\')
            AND ($2::text IS NULL OR $2 = ANY(u.roles))
            AND ($3::text IS NULL
                 OR ($3 = 'active' AND u.disabled_at IS NULL)
                 OR ($3 = 'disabled' AND u.disabled_at IS NOT NULL)))
       SELECT f.*, t.total, ${ORG_COLUMNS('f.id')}
         FROM (SELECT COUNT(*)::int AS total FROM filtered) t
         LEFT JOIN LATERAL (
           SELECT * FROM filtered ORDER BY created_at DESC, id LIMIT $4 OFFSET $5
         ) f ON TRUE
        ORDER BY f.created_at DESC, f.id`,
      [
        filter.pattern ?? null,
        filter.role ?? null,
        filter.status ?? null,
        page.limit,
        page.offset,
      ],
    );
    const total = result.rows[0]?.total ?? 0;
    // A page past the end yields one all-NULL row that still carries `total`.
    const rows = result.rows.filter((row) => row.id !== null);
    return { rows, total: Number(total) };
  }

  async findView(
    userId: string,
    client?: PoolClient,
  ): Promise<AdminUserRow | null> {
    const sql = `SELECT ${VIEW_COLUMNS}, ${ORG_COLUMNS('u.id')}
                   FROM users u LEFT JOIN profiles p ON p.user_id = u.id
                  WHERE u.id = $1`;
    return client
      ? this.queryOneWith<AdminUserRow>(client, sql, [userId])
      : this.queryOne<AdminUserRow>(sql, [userId]);
  }

  /**
   * Locks every active admin row in id order (deadlock-free) and returns
   * their ids. Two concurrent demotions/locks serialise here, and the second
   * one re-reads the rows after the first commits.
   */
  async lockActiveAdmins(client: PoolClient): Promise<string[]> {
    const result = await this.queryWith<{ id: string }>(
      client,
      `SELECT id FROM users
        WHERE 'admin' = ANY(roles) AND disabled_at IS NULL
        ORDER BY id
        FOR UPDATE`,
    );
    return result.rows.map((row) => row.id);
  }

  async findForUpdate(
    client: PoolClient,
    userId: string,
  ): Promise<AdminUserLockRow | null> {
    return this.queryOneWith<AdminUserLockRow>(
      client,
      `SELECT id, roles, disabled_at FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
  }

  async setRoles(
    client: PoolClient,
    userId: string,
    roles: string[],
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE users SET roles = $2, updated_at = NOW() WHERE id = $1`,
      [userId, roles],
    );
  }

  /** `lock = null` unlocks; otherwise stamps NOW(), the acting admin and the reason. */
  async setDisabled(
    client: PoolClient,
    userId: string,
    lock: { by: string; reason: string } | null,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE users
          SET disabled_at = CASE WHEN $2::uuid IS NULL THEN NULL ELSE NOW() END,
              disabled_by = $2::uuid,
              disabled_reason = $3,
              updated_at = NOW()
        WHERE id = $1`,
      [userId, lock?.by ?? null, lock?.reason ?? null],
    );
  }
}
