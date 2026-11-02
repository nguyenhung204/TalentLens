import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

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
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (clause: (p: string) => string, value: unknown) => {
      values.push(value);
      where.push(clause(`$${values.length}`));
    };

    if (filter.actorUserId) {
      add((p) => `a.actor_user_id = ${p}::uuid`, filter.actorUserId);
    } else if (filter.actorEmailPattern) {
      add((p) => `u.email ILIKE ${p}`, filter.actorEmailPattern);
    }
    if (filter.actionPattern) {
      add((p) => `a.action ILIKE ${p}`, filter.actionPattern);
    }
    if (filter.entityType) {
      add((p) => `a.entity_type = ${p}`, filter.entityType);
    }
    if (filter.entityId) {
      add((p) => `a.entity_id = ${p}::uuid`, filter.entityId);
    }
    if (filter.from) {
      add((p) => `a.created_at >= ${p}::timestamptz`, filter.from);
    }
    if (filter.to) add((p) => `a.created_at < ${p}::timestamptz`, filter.to);
    if (filter.cursor) {
      values.push(filter.cursor.createdAt, filter.cursor.id);
      where.push(
        `(a.created_at, a.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(filter.limit);

    const result = await this.query<AdminAuditRow>(
      `SELECT a.id, a.created_at,
              to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
              a.actor_user_id, u.email AS actor_email,
              a.action, a.entity_type, a.entity_id, a.organization_id, a.payload
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${values.length}`,
      values,
    );
    return result.rows;
  }
}
