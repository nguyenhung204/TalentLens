import type { Logger } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import type { AuditLogRepository } from '../database';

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
  audit: Pick<AuditLogRepository, 'recordAdminReportAccess'>,
  logger: Pick<Logger, 'warn'>,
  input: {
    actorUserId: string;
    sessionId: string;
    organizationId: string | null;
    operation: AdminReportOperation;
  },
): Promise<void> {
  try {
    await audit.recordAdminReportAccess({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      action: ADMIN_REPORT_ACCESS_ACTION,
      sessionId: input.sessionId,
      operation: input.operation,
      dedupeMinutes: ADMIN_ACCESS_DEDUPE_MINUTES,
    });
  } catch (error) {
    // The audit write must not hide the report from the operator.
    logger.warn(
      `Failed to audit admin report access session=${input.sessionId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
