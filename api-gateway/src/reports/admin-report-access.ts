import type { Logger } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import type { DatabaseService } from '../database';

/**
 * Cross-organization report access by a platform admin (role Admin), used by
 * the admin "problem sessions" page. Recruiters keep the organization
 * membership check; only admins take this path, and every access is audited.
 */
export type AdminReportOperation =
  | 'report_read'
  | 'media_read'
  | 'transcript_review'
  | 'decision_review'
  | 're_evaluate';

export const ADMIN_REPORT_ACCESS_ACTION = 'admin_report_access';
/** Polling (transcript-review during a re-evaluation) logs once per window. */
export const ADMIN_ACCESS_DEDUPE_MINUTES = 30;

export function isPlatformAdmin(user: Pick<JwtPayload, 'roles'>): boolean {
  return Array.isArray(user.roles) && user.roles.includes(Role.Admin);
}

export async function recordAdminReportAccess(
  db: Pick<DatabaseService, 'query'>,
  logger: Pick<Logger, 'warn'>,
  input: {
    actorUserId: string;
    sessionId: string;
    organizationId: string | null;
    operation: AdminReportOperation;
  },
): Promise<void> {
  try {
    await db.query(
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
        ADMIN_REPORT_ACCESS_ACTION,
        input.sessionId,
        input.operation,
        String(ADMIN_ACCESS_DEDUPE_MINUTES),
      ],
    );
  } catch (error) {
    // The audit write must not hide the report from the operator.
    logger.warn(
      `Failed to audit admin report access session=${input.sessionId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
