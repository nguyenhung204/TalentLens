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
}
