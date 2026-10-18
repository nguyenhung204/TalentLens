import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database';
import {
  type AdminReportOperation,
  recordAdminReportAccess,
} from './admin-report-access';

export interface ReportSessionAccess {
  sessionId: string;
  organizationId: string | null;
  status: string;
  pipStatus: string | null;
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

interface AccessRow {
  id: string;
  organization_id: string | null;
  status: string;
  pip_status: string | null;
}

/**
 * HR access to one session's report: the caller must be a member of the
 * organization that owns the session's campaign (or a platform admin, see
 * ReportAccessOptions). Candidates (session owners) never pass this check.
 */
@Injectable()
export class ReportAccessService {
  private readonly logger = new Logger(ReportAccessService.name);

  constructor(private readonly db: DatabaseService) {}

  async load(
    userId: string,
    sessionId: string,
    options: ReportAccessOptions = {},
  ): Promise<ReportSessionAccess> {
    const member = await this.db.query<AccessRow>(
      `SELECT s.id, c.organization_id, s.status,
              pip.status AS pip_status
       FROM interview_sessions s
       JOIN campaigns c ON c.id = s.campaign_id
       JOIN organization_members om ON om.org_id = c.organization_id
       LEFT JOIN interview_pip_media pip ON pip.session_id = s.id
       WHERE s.id = $1 AND om.user_id = $2
       GROUP BY s.id, c.organization_id, s.status, pip.status`,
      [sessionId, userId],
    );
    let row: AccessRow | undefined = member.rows[0];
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
    };
  }

  /** Report must be final: session completed and rich media ready. */
  async assertReportReady(
    userId: string,
    sessionId: string,
    options: ReportAccessOptions = {},
  ): Promise<ReportSessionAccess> {
    const access = await this.load(userId, sessionId, options);
    if (access.status !== 'completed' || access.pipStatus !== 'ready') {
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
    const result = await this.db.query<AccessRow>(
      `SELECT s.id, c.organization_id, s.status, pip.status AS pip_status
       FROM interview_sessions s
       LEFT JOIN campaigns c ON c.id = s.campaign_id
       LEFT JOIN interview_pip_media pip ON pip.session_id = s.id
       WHERE s.id = $1
       LIMIT 1`,
      [sessionId],
    );
    const row = result.rows[0];
    if (row) {
      await recordAdminReportAccess(this.db, this.logger, {
        actorUserId: userId,
        sessionId,
        organizationId: row.organization_id ?? null,
        operation: options.operation ?? 'report_read',
      });
    }
    return row;
  }
}
