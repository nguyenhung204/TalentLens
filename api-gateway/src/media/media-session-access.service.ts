import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditLogRepository,
  CampaignRepository,
  InterviewMediaRepository,
} from '../database';
import { recordAdminReportAccess } from '../reports/admin-report-access';

/** Who may write (the candidate) or read (candidate or org HR) session media. */
@Injectable()
export class MediaSessionAccess {
  private readonly logger = new Logger(MediaSessionAccess.name);

  constructor(
    private readonly media: InterviewMediaRepository,
    private readonly campaigns: CampaignRepository,
    private readonly auditLog: AuditLogRepository,
  ) {}

  /** Only the candidate who owns the session may upload its media. */
  async assertWriteAccess(userId: string, sessionId: string) {
    const session = await this.media.findOwnerForMedia(sessionId);
    if (!session) throw new NotFoundException('Session not found');
    if (session.user_id !== userId) {
      throw new ForbiddenException(
        'Only the candidate can upload session media',
      );
    }
    return session;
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
    const session = await this.media.findForMediaReadAccess(sessionId);
    if (!session) throw new NotFoundException('Session not found');
    if (session.user_id === userId) return session;

    // HR member of campaign org
    if (session.campaign_id) {
      const isHr = await this.campaigns.isOrgMemberOfCampaign(
        session.campaign_id,
        userId,
      );
      if (isHr) return session;
    }
    if (options.platformAdmin) {
      const organizationId = await this.campaigns.findOrganizationId(
        session.campaign_id,
      );
      await recordAdminReportAccess(this.auditLog, this.logger, {
        actorUserId: userId,
        sessionId,
        organizationId,
        operation: 'media_read',
      });
      return session;
    }
    throw new ForbiddenException('No access to this session media');
  }
}
