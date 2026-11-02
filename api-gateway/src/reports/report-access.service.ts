import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditLogRepository, ReportQueryRepository } from '../database';
import type { ReportAccessRow as AccessRow } from '../database/repositories/report-query.repository';
import {
  type AdminReportOperation,
  recordAdminReportAccess,
} from './admin-report-access';

export interface ReportSessionAccess {
  sessionId: string;
  organizationId: string | null;
  status: string;
  pipStatus: string | null;
  /** rich_media_jobs.status; null for sessions without a reconciliation row. */
  richMediaJobStatus?: string | null;
}

export interface ReportAccessOptions {
  /**
   * Platform admin (role Admin): may open any organization's report for
   * support/ops (admin "problem sessions" page). Every such access is
   * written to audit_logs. Recruiters keep the membership check.
   */
  platformAdmin?: boolean;
  operation?: AdminReportOperation;
}

/**
 * Rich media is finished once the PiP render reached a terminal state (ready
 * or failed) or the reconciliation job gave up. A failed recording must not
 * hide the report from HR: the review page shows "video unavailable" instead.
 */
export function isRichMediaFinished(
  pipStatus: string | null | undefined,
  jobStatus: string | null | undefined,
): boolean {
  return (
    pipStatus === 'ready' || pipStatus === 'failed' || jobStatus === 'failed'
  );
}

/**
 * HR access to one session's report: the caller must be a member of the
 * organization that owns the session's campaign (or a platform admin, see
 * ReportAccessOptions). Candidates (session owners) never pass this check.
 */
@Injectable()
export class ReportAccessService {
  private readonly logger = new Logger(ReportAccessService.name);

  constructor(
    private readonly queries: ReportQueryRepository,
    private readonly auditLog: AuditLogRepository,
  ) {}

  async load(
    userId: string,
    sessionId: string,
    options: ReportAccessOptions = {},
  ): Promise<ReportSessionAccess> {
    let row: AccessRow | undefined =
      (await this.queries.findForMember(sessionId, userId)) ?? undefined;
    if (!row && options.platformAdmin) {
      row = await this.loadAsPlatformAdmin(userId, sessionId, options);
    }
    if (!row) {
      throw new NotFoundException(
        `Session ${sessionId} not found or forbidden`,
      );
    }
    return {
      sessionId: row.id,
      organizationId: row.organization_id ?? null,
      status: row.status,
      pipStatus: row.pip_status,
      richMediaJobStatus: row.job_status ?? null,
    };
  }

  /**
   * Report must be final: session completed and rich media finished (PiP
   * ready, PiP failed, or the rich-media job failed for good).
   */
  async assertReportReady(
    userId: string,
    sessionId: string,
    options: ReportAccessOptions = {},
  ): Promise<ReportSessionAccess> {
    const access = await this.load(userId, sessionId, options);
    if (
      access.status !== 'completed' ||
      !isRichMediaFinished(access.pipStatus, access.richMediaJobStatus)
    ) {
      throw new BadRequestException(
        `Report ${sessionId} is still processing rich media and offline STT`,
      );
    }
    return access;
  }

  private async loadAsPlatformAdmin(
    userId: string,
    sessionId: string,
    options: ReportAccessOptions,
  ): Promise<AccessRow | undefined> {
    const row =
      (await this.queries.findForPlatformAdmin(sessionId)) ?? undefined;
    if (row) {
      await recordAdminReportAccess(this.auditLog, this.logger, {
        actorUserId: userId,
        sessionId,
        organizationId: row.organization_id ?? null,
        operation: options.operation ?? 'report_read',
      });
    }
    return row;
  }
}
