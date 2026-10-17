import {
  BadRequestException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FileService } from '../files/file.service';
import { OutboxService } from '../outbox/outbox.service';
import {
  DatabaseService,
  CampaignRepository,
  PageBounds,
  PageQuery,
  resolvePage,
} from '../database';
import {
  AddCampaignCandidateDto,
  AttachCampaignCvDto,
  ConfirmCandidateCvUploadDto,
  RequestCandidateCvUploadDto,
} from './dto';
import { assertCampaignNotExpired } from './campaign-expiration';

/**
 * The HR UI (jobs/[id], candidates, reports) still loads a campaign's whole
 * roster in one call, so the default page is far above a real campaign.
 */
const CANDIDATE_LIST_PAGE: PageBounds = { defaultLimit: 500, maxLimit: 1000 };

@Injectable()
export class CampaignCandidatesService {
  private readonly logger = new Logger(CampaignCandidatesService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly campaignRepo: CampaignRepository,
    private readonly files: FileService,
    private readonly outbox: OutboxService,
  ) {}

  private async getScoped(userId: string, campaignId: string) {
    return this.campaignRepo.findScopedOrFail(userId, campaignId);
  }

  private async assertCampaignCandidate(
    campaignId: string,
    candidateId: string,
  ) {
    const result = await this.db.query(
      `SELECT 1 FROM campaign_candidates WHERE campaign_id = $1 AND candidate_id = $2`,
      [campaignId, candidateId],
    );
    if (!result.rows[0]) {
      throw new NotFoundException('Candidate is not part of this campaign');
    }
  }

  async addCandidate(
    userId: string,
    campaignId: string,
    dto: AddCampaignCandidateDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const candidate = await client.query(
        `INSERT INTO candidates (organization_id, email, full_name, phone)
         VALUES ($1, lower($2), $3, $4)
         ON CONFLICT (organization_id, email) DO UPDATE
         SET full_name = EXCLUDED.full_name, phone = COALESCE(EXCLUDED.phone, candidates.phone)
         RETURNING *`,
        [campaign.organization_id, dto.email, dto.full_name, dto.phone ?? null],
      );
      const attached = await client.query(
        `INSERT INTO campaign_candidates (campaign_id, candidate_id)
         SELECT $1, $2
         WHERE EXISTS (
           SELECT 1 FROM campaigns
           WHERE id = $1
             AND (expires_at IS NULL OR expires_at > clock_timestamp())
         )
         ON CONFLICT (campaign_id, candidate_id) DO UPDATE SET campaign_id = EXCLUDED.campaign_id
         RETURNING *`,
        [campaignId, candidate.rows[0].id],
      );
      if (!attached.rows[0]) {
        throw new GoneException('Campaign has expired');
      }
      await client.query('COMMIT');
      return { ...attached.rows[0], candidate: candidate.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listCandidates(
    userId: string,
    campaignId: string,
    pageQuery: PageQuery = {},
  ) {
    await this.getScoped(userId, campaignId);
    const { limit, offset } = resolvePage(pageQuery, CANDIDATE_LIST_PAGE);
    const result = await this.db.query(
      `SELECT cc.*, c.email, c.full_name, c.phone, c.user_id,
              cv.original_filename AS cv_filename,
              i.id AS invite_id, i.token AS invite_token, i.status AS invite_status,
              i.session_id, i.expires_at AS invite_expires_at
       FROM campaign_candidates cc
       JOIN candidates c ON c.id = cc.candidate_id
       LEFT JOIN cv_documents cv ON cv.id = cc.cv_document_id
       LEFT JOIN LATERAL (
         SELECT id, token, status, session_id, expires_at FROM invites
         WHERE campaign_id = cc.campaign_id AND candidate_id = cc.candidate_id
         ORDER BY created_at DESC LIMIT 1
       ) i ON TRUE
       WHERE cc.campaign_id = $1
       ORDER BY c.created_at DESC, cc.candidate_id DESC
       LIMIT $2 OFFSET $3`,
      [campaignId, limit, offset],
    );
    return result.rows;
  }

  async removeCandidate(
    userId: string,
    campaignId: string,
    candidateId: string,
  ) {
    await this.getScoped(userId, campaignId);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const membership = await client.query(
        `SELECT 1 FROM campaign_candidates
         WHERE campaign_id = $1 AND candidate_id = $2
         FOR UPDATE`,
        [campaignId, candidateId],
      );
      if (!membership.rows[0]) {
        throw new NotFoundException('Candidate is not part of this campaign');
      }

      const activeInvite = await client.query(
        `SELECT 1 FROM invites
         WHERE campaign_id = $1 AND candidate_id = $2 AND status = 'IN_PROGRESS'
         LIMIT 1`,
        [campaignId, candidateId],
      );
      if (activeInvite.rows[0]) {
        throw new BadRequestException(
          'Cannot remove a candidate with an interview in progress',
        );
      }

      await client.query(
        `DELETE FROM invites WHERE campaign_id = $1 AND candidate_id = $2`,
        [campaignId, candidateId],
      );
      await client.query(
        `DELETE FROM campaign_candidates
         WHERE campaign_id = $1 AND candidate_id = $2`,
        [campaignId, candidateId],
      );
      await client.query('COMMIT');
      return { deleted: true };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async attachCv(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: AttachCampaignCvDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    const result = await this.db.query(
      `UPDATE campaign_candidates cc
       SET cv_document_id = $1
       FROM candidates c, cv_documents cv
       WHERE cc.campaign_id = $2 AND cc.candidate_id = $3
         AND c.id = cc.candidate_id
         AND c.organization_id = $4
         AND cv.id = $1
         AND (cv.organization_id IS NULL OR cv.organization_id = $4)
       RETURNING cc.*`,
      [dto.cv_document_id, campaignId, candidateId, campaign.organization_id],
    );
    if (!result.rows[0]) {
      throw new NotFoundException('Campaign candidate or CV not found');
    }
    await this.db.query(
      `UPDATE cv_documents SET organization_id = $1, candidate_id = $2 WHERE id = $3`,
      [campaign.organization_id, candidateId, dto.cv_document_id],
    );
    return result.rows[0];
  }

  async removeCandidateCv(
    userId: string,
    campaignId: string,
    candidateId: string,
  ) {
    await this.getScoped(userId, campaignId);
    const client = await this.db.getClient();
    let minioPath: string | null = null;
    let documentDeleted = false;
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT cc.cv_document_id, cv.minio_path
         FROM campaign_candidates cc
         LEFT JOIN cv_documents cv ON cv.id = cc.cv_document_id
         WHERE cc.campaign_id = $1 AND cc.candidate_id = $2
         FOR UPDATE OF cc`,
        [campaignId, candidateId],
      );
      const row = result.rows[0];
      if (!row) {
        throw new NotFoundException('Candidate is not part of this campaign');
      }
      if (!row.cv_document_id) {
        throw new NotFoundException('Candidate CV not found');
      }

      const session = await client.query(
        'SELECT 1 FROM interview_sessions WHERE cv_document_id = $1 LIMIT 1',
        [row.cv_document_id],
      );
      if (session.rows[0]) {
        throw new BadRequestException(
          'Cannot delete a CV that is already used by an interview',
        );
      }

      await client.query(
        `UPDATE campaign_candidates SET cv_document_id = NULL
         WHERE campaign_id = $1 AND candidate_id = $2`,
        [campaignId, candidateId],
      );
      const deleted = await client.query(
        `DELETE FROM cv_documents
         WHERE id = $1
           AND NOT EXISTS (
             SELECT 1 FROM campaign_candidates WHERE cv_document_id = $1
           )
         RETURNING minio_path`,
        [row.cv_document_id],
      );
      documentDeleted = Boolean(deleted.rows[0]);
      minioPath = deleted.rows[0]?.minio_path ?? null;
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    if (documentDeleted && minioPath) {
      await this.files.deleteObject(minioPath);
    }
    return { deleted: true };
  }

  /**
   * Presigned PUT so HR can upload a candidate's CV PDF directly
   * from the campaign detail page.
   */
  async requestCandidateCvUpload(
    userId: string,
    campaignId: string,
    candidateId: string,
    _dto: RequestCandidateCvUploadDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    await this.assertCampaignCandidate(campaignId, candidateId);
    return this.files.generateOrgUploadUrl(
      campaign.organization_id,
      candidateId,
    );
  }

  async confirmCandidateCvUpload(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: ConfirmCandidateCvUploadDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    await this.assertCampaignCandidate(campaignId, candidateId);

    const minioPath = this.files.buildOrgCvMinioPath(
      campaign.organization_id,
      candidateId,
      dto.file_id,
    );
    // Size/type of the stored object, not the client's claim (presigned PUT).
    const { size } = await this.files.verifyUpload(minioPath);

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO cv_documents (
           id, user_id, organization_id, candidate_id, minio_path,
           original_filename, file_size, upload_timestamp, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), 'processing')
         ON CONFLICT (id) DO UPDATE SET
           organization_id = EXCLUDED.organization_id,
           candidate_id = EXCLUDED.candidate_id,
           original_filename = EXCLUDED.original_filename,
           file_size = EXCLUDED.file_size,
           processing_status = 'processing'`,
        [
          dto.file_id,
          userId,
          campaign.organization_id,
          candidateId,
          minioPath,
          dto.original_filename,
          size,
        ],
      );

      await client.query(
        `UPDATE campaign_candidates SET cv_document_id = $1
         WHERE campaign_id = $2 AND candidate_id = $3`,
        [dto.file_id, campaignId, candidateId],
      );

      await this.outbox.publishEvent(client, {
        aggregateType: 'cv_document',
        aggregateId: dto.file_id,
        eventType: 'cv.uploaded',
        topic: 'cv.uploaded',
        payload: {
          userId,
          fileId: dto.file_id,
          minioPath,
          size,
          campaignId,
          candidateId,
        },
      });

      await client.query('COMMIT');
      this.logger.log(
        `CV ${dto.file_id} uploaded for candidate ${candidateId} in campaign ${campaignId}`,
      );
      return { file_id: dto.file_id, minio_path: minioPath };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
