import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditLogRepository, DatabaseService } from '../database';
import { recordAdminReportAccess } from '../reports/admin-report-access';

/** Who may write (the candidate) or read (candidate or org HR) session media. */
@Injectable()
export class MediaSessionAccess {
  private readonly logger = new Logger(MediaSessionAccess.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly auditLog: AuditLogRepository,
  ) {}

  /** Only the candidate who owns the session may upload its media. */
  async assertWriteAccess(userId: string, sessionId: string) {
    const result = await this.db.query(
      `SELECT s.id, s.user_id FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    if (!result.rows[0]) throw new NotFoundException('Session not found');
    if (result.rows[0].user_id !== userId) {
      throw new ForbiddenException(
        'Only the candidate can upload session media',
      );
    }
    return result.rows[0];
  }

  /**
   * The candidate, an HR member of the campaign's organization, or a
   * platform admin (cross-organization support access, always audited).
   */
  async assertReadAccess(
    userId: string,
    sessionId: string,
    options: { platformAdmin?: boolean } = {},
  ) {
    const result = await this.db.query(
      `SELECT s.id, s.user_id, s.campaign_id, s.status
       FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    if (!result.rows[0]) throw new NotFoundException('Session not found');
    const session = result.rows[0];
    if (session.user_id === userId) return session;

    // HR member of campaign org
    if (session.campaign_id) {
      const hr = await this.db.query(
        `SELECT 1 FROM campaigns c
         JOIN organization_members om ON om.org_id = c.organization_id
         WHERE c.id = $1 AND om.user_id = $2`,
        [session.campaign_id, userId],
      );
      if (hr.rows[0]) return session;
    }
    if (options.platformAdmin) {
      const org = await this.db.query<{ organization_id: string | null }>(
        `SELECT organization_id FROM campaigns WHERE id = $1`,
        [session.campaign_id ?? null],
      );
      await recordAdminReportAccess(this.auditLog, this.logger, {
        actorUserId: userId,
        sessionId,
        organizationId: org.rows[0]?.organization_id ?? null,
        operation: 'media_read',
      });
      return session;
    }
    throw new ForbiddenException('No access to this session media');
  }
}
