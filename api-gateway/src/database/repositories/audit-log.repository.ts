import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import {
  AUDIT_COLUMNS,
  auditWhere,
  type AdminAuditFilter,
} from './audit-log-filter';

export type { AdminAuditFilter };

export interface AuditTrailRow {
  actor: string;
  action: string;
  entity_type: string;
  created_at: Date;
  payload: Record<string, unknown>;
}

export interface InsertSessionAuditInput {
  organizationId: string | null;
  actorUserId: string;
  action: string;
  sessionId: string;
  payload: Record<string, unknown>;
}

export interface DedupedAuditInput {
  organizationId: string | null;
  actorUserId: string;
  sessionId: string;
  dedupeMinutes: number;
}

export interface AdminAccessAuditInput extends DedupedAuditInput {
  action: string;
  operation: string;
}

export interface AdminAuditEntryInput {
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  /** Already redacted JSON text. */
  payloadJson: string;
}

export interface AdminAuditSearch {
  /** Exact actor id (uuid). */
  actorUserId?: string;
  /** LIKE pattern matched against the actor email. */
  actorEmailPattern?: string;
  /** LIKE pattern matched against the action. */
  actionPattern?: string;
  entityType?: string;
  entityId?: string;
  from?: string;
  to?: string;
  cursor?: { createdAt: string; id: string };
  /** Rows to fetch (callers ask for one extra to detect another page). */
  limit: number;
}

export interface AdminAuditRow {
  id: string;
  created_at: Date | string;
  cursor_ts: string;
  actor_user_id: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  organization_id: string | null;
  payload: unknown;
}

export interface SystemSessionAuditInput {
  organizationId: string | null;
  action: string;
  sessionId: string;
  payload: Record<string, unknown>;
}

type AdminAuditCountedRow = Omit<AdminAuditRow, 'id'> & {
  id: string | null;
  total_count: number;
};

/**
 * Persistence boundary for audit_logs rows about interview sessions.
 */
@Injectable()
export class AuditLogRepository extends BaseRepository {
  /** Append one audit row for a session, inside the caller's transaction. */
  async insertSessionAudit(
    client: PoolClient,
    input: InsertSessionAuditInput,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO audit_logs
       (organization_id, actor_user_id, action, entity_type, entity_id, payload)
     VALUES ($1, $2, $3, 'interview_session', $4, $5::jsonb)`,
      [
        input.organizationId,
        input.actorUserId,
        input.action,
        input.sessionId,
        JSON.stringify(input.payload),
      ],
    );
  }

  /** Newest-first audit trail (max 50 rows) for one session. */
  async listForSession(sessionId: string): Promise<AuditTrailRow[]> {
    const result = await this.query<AuditTrailRow>(
      `SELECT a.action, a.entity_type, a.created_at, a.payload,
              COALESCE(u.email, 'system') AS actor
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.entity_type = 'interview_session' AND a.entity_id = $1
       ORDER BY a.created_at DESC
       LIMIT 50`,
      [sessionId],
    );
    return result.rows;
  }

  /** One `report_viewed` row per actor per session per dedupe window. */
  async recordReportViewed(input: DedupedAuditInput): Promise<void> {
    await this.query(
      `INSERT INTO audit_logs
           (organization_id, actor_user_id, action, entity_type, entity_id, payload)
         SELECT $1, $2, 'report_viewed', 'interview_session', $3, '{}'::jsonb
         WHERE NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE actor_user_id = $2
             AND action = 'report_viewed'
             AND entity_type = 'interview_session'
             AND entity_id = $3
             AND created_at > NOW() - ($4 || ' minutes')::interval
         )`,
      [
        input.organizationId,
        input.actorUserId,
        input.sessionId,
        String(input.dedupeMinutes),
      ],
    );
  }

  /** Cross-organization admin access, deduped per actor/session/operation. */
  async recordAdminReportAccess(input: AdminAccessAuditInput): Promise<void> {
    await this.query(
      `INSERT INTO audit_logs
         (organization_id, actor_user_id, action, entity_type, entity_id, payload)
       SELECT $1::uuid, $2::uuid, $3::text, 'interview_session', $4::uuid,
              jsonb_build_object('operation', $5::text, 'cross_organization', true)
       WHERE NOT EXISTS (
         SELECT 1 FROM audit_logs
         WHERE actor_user_id = $2::uuid
           AND action = $3::text
           AND entity_type = 'interview_session'
           AND entity_id = $4::uuid
           AND payload->>'operation' = $5::text
           AND created_at > NOW() - ($6::text || ' minutes')::interval
       )`,
      [
        input.organizationId,
        input.actorUserId,
        input.action,
        input.sessionId,
        input.operation,
        String(input.dedupeMinutes),
      ],
    );
  }

  /** Append one actor-less (system) audit row for a session, in the caller's transaction. */
  async insertSystemSessionAudit(
    client: PoolClient,
    input: SystemSessionAuditInput,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO audit_logs
       (organization_id, actor_user_id, action, entity_type, entity_id, payload)
     VALUES ($1, NULL, $2, 'interview_session', $3, $4::jsonb)`,
      [
        input.organizationId,
        input.action,
        input.sessionId,
        JSON.stringify(input.payload),
      ],
    );
  }

  /** Append an admin-operations audit row (own transaction when no client is given). */
  async insertAdminEntry(
    entry: AdminAuditEntryInput,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)`;
    const values = [
      entry.actorUserId,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.payloadJson,
    ];
    if (client) await this.queryWith(client, sql, values);
    else await this.query(sql, values);
  }

  /** Audit a mail queue operator action (pause / resume / retry-failed). */
  async insertMailQueueAction(
    userId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, payload) VALUES ($1, $2, 'mail_queue', $3::jsonb)",
      [userId, action, JSON.stringify(payload)],
    );
  }

  /** Keyset-paged (created_at DESC, id DESC) browse of the audit log. */
  async search(filter: AdminAuditSearch): Promise<AdminAuditRow[]> {
    const { where, values } = auditWhere(filter);
    if (filter.cursor) {
      values.push(filter.cursor.createdAt, filter.cursor.id);
      where.push(
        `(a.created_at, a.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(filter.limit);
    const result = await this.query<AdminAuditRow>(
      `SELECT ${AUDIT_COLUMNS}
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${values.length}`,
      values,
    );
    return result.rows;
  }

  /**
   * Numbered page + exact total, bounded by a statement timeout on the
   * caller's transaction. A page past the end still returns the total.
   */
  async searchPage(
    client: PoolClient,
    filter: AdminAuditFilter,
    page: { limit: number; offset: number; timeoutMs: number },
  ): Promise<{ rows: AdminAuditRow[]; total: number }> {
    await this.queryWith(
      client,
      `SELECT set_config('statement_timeout', $1, true)`,
      [String(Math.floor(page.timeoutMs))],
    );
    const { where, values } = auditWhere(filter);
    values.push(page.limit, page.offset);
    const result = await this.queryWith<AdminAuditCountedRow>(
      client,
      `WITH filtered AS (
         SELECT ${AUDIT_COLUMNS}
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       )
       SELECT p.*, t.total_count
       FROM (SELECT COUNT(*)::int AS total_count FROM filtered) t
       LEFT JOIN LATERAL (
         SELECT * FROM filtered ORDER BY created_at DESC, id DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}
       ) p ON TRUE
       ORDER BY p.created_at DESC, p.id DESC`,
      values,
    );
    const total = Number(result.rows[0]?.total_count ?? 0);
    // Rows keep their total_count column; callers map fields explicitly.
    const rows = result.rows.filter(
      (row): row is AdminAuditCountedRow & { id: string } => row.id !== null,
    );
    return { rows, total };
  }
}
