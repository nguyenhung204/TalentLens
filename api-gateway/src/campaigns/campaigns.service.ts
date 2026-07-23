import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Pool } from 'pg';
import { JDService } from '../job-descriptions/jd.service';
import { FileService } from '../files/file.service';
import { OutboxService } from '../outbox/outbox.service';
import { PG_POOL } from '../interviews/pg.provider';
import { CvImportService } from './cv-import.service';
import {
  AddCampaignCandidateDto,
  AttachCampaignCvDto,
  ConfirmCandidateCvUploadDto,
  ConfirmImportCvUploadDto,
  ConfirmImportDraftDto,
  CreateCampaignDto,
  CreateCampaignWithJdDto,
  ReplaceCampaignQuestionsDto,
  RequestCandidateCvUploadDto,
  RequestImportCvUploadDto,
  UpdateCampaignDto,
} from './dto';

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly files: FileService,
    private readonly cvImport: CvImportService,
    private readonly jdService: JDService,
    private readonly outbox: OutboxService,
  ) {}

  private async assertMember(userId: string, orgId: string) {
    const member = await this.pool.query(
      `SELECT 1 FROM organization_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, userId],
    );
    if (!member.rows[0])
      throw new ForbiddenException('Organization access denied');
  }

  private async getScoped(userId: string, campaignId: string) {
    const result = await this.pool.query(
      `SELECT c.* FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [campaignId, userId],
    );
    if (!result.rows[0]) throw new NotFoundException('Campaign not found');
    return result.rows[0];
  }

  async createWithJd(userId: string, dto: CreateCampaignWithJdDto) {
    const jd = await this.jdService.createJobDescription(userId, {
      title: dto.title,
      description_text: dto.jd_text,
    });
    return this.create(userId, {
      ...dto,
      job_description_id: jd.id,
    });
  }

  async create(userId: string, dto: CreateCampaignDto) {
    await this.assertMember(userId, dto.organization_id);
    const result = await this.pool.query(
      `INSERT INTO campaigns
       (organization_id, title, job_description_id,
        language_preference, expires_at, screen_record_optional, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        dto.organization_id,
        dto.title,
        dto.job_description_id ?? null,
        dto.language_preference,
        dto.expires_at ?? null,
        dto.screen_record_optional ?? true,
        userId,
      ],
    );
    return result.rows[0];
  }

  async listQuestions(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    const result = await this.pool.query(
      `SELECT * FROM campaign_questions
       WHERE campaign_id = $1 ORDER BY sort_order ASC, created_at ASC`,
      [campaignId],
    );
    return result.rows;
  }

  async replaceQuestions(
    userId: string,
    campaignId: string,
    dto: ReplaceCampaignQuestionsDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    if (campaign.status !== 'draft' && campaign.status !== 'published') {
      throw new BadRequestException(
        'Questions can only be edited for draft or published campaigns',
      );
    }
    if (!dto.questions?.length) {
      throw new BadRequestException('At least one question is required');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM campaign_questions WHERE campaign_id = $1`,
        [campaignId],
      );
      for (const q of dto.questions) {
        await client.query(
          `INSERT INTO campaign_questions
           (campaign_id, question_bank_item_id, question_text, expected_answer,
            language, source, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            campaignId,
            q.question_bank_item_id ?? null,
            q.question_text,
            q.expected_answer ?? '',
            q.language,
            q.source === 'system' ? 'hr' : q.source,
            q.sort_order,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.listQuestions(userId, campaignId);
  }

  async recommendQuestions(userId: string, campaignId: string, limit = 20) {
    const campaign = await this.getScoped(userId, campaignId);
    if (!campaign.job_description_id) {
      return [];
    }
    const jd = await this.pool.query(
      `SELECT description_text, competencies FROM job_descriptions WHERE id = $1`,
      [campaign.job_description_id],
    );
    if (!jd.rows[0]) return [];

    const jdText = String(jd.rows[0].description_text ?? '').toLowerCase();
    const competencies: string[] = Array.isArray(jd.rows[0].competencies)
      ? jd.rows[0].competencies
      : [];

    const systemQuestions = await this.pool.query(
      `SELECT * FROM question_bank_items
       WHERE scope = 'system'
       ORDER BY created_at ASC`,
    );

    const scored = systemQuestions.rows.map((q) => {
      const tags: string[] = q.tags ?? [];
      let score = 0;
      for (const tag of tags) {
        const t = String(tag).toLowerCase();
        if (jdText.includes(t)) score += 2;
        for (const comp of competencies) {
          if (String(comp).toLowerCase().includes(t)) score += 3;
        }
      }
      if (q.category && jdText.includes(String(q.category).toLowerCase())) {
        score += 1;
      }
      return { ...q, recommendation_score: score };
    });

    return scored
      .sort((a, b) => b.recommendation_score - a.recommendation_score)
      .slice(0, limit);
  }

  async list(userId: string, orgId: string) {
    await this.assertMember(userId, orgId);
    const result = await this.pool.query(
      `SELECT * FROM campaigns WHERE organization_id = $1 ORDER BY created_at DESC`,
      [orgId],
    );
    return result.rows;
  }

  get(userId: string, campaignId: string) {
    return this.getScoped(userId, campaignId);
  }

  async update(userId: string, campaignId: string, dto: UpdateCampaignDto) {
    const campaign = await this.getScoped(userId, campaignId);
    if (campaign.status !== 'draft') {
      throw new BadRequestException('Only draft campaigns can be edited');
    }
    const result = await this.pool.query(
      `UPDATE campaigns SET
       title = COALESCE($1, title),
       job_description_id = COALESCE($2, job_description_id),
       language_preference = COALESCE($3, language_preference),
       expires_at = COALESCE($4, expires_at),
       screen_record_optional = COALESCE($5, screen_record_optional)
       WHERE id = $6 RETURNING *`,
      [
        dto.title ?? null,
        dto.job_description_id ?? null,
        dto.language_preference ?? null,
        dto.expires_at ?? null,
        dto.screen_record_optional ?? null,
        campaignId,
      ],
    );
    return result.rows[0];
  }

  async remove(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    const active = await this.pool.query(
      `SELECT 1 FROM invites
       WHERE campaign_id = $1 AND status = 'IN_PROGRESS'
       LIMIT 1`,
      [campaignId],
    );
    if (active.rows[0]) {
      throw new BadRequestException(
        'Cannot delete a campaign with an interview in progress',
      );
    }
    await this.pool.query('DELETE FROM campaigns WHERE id = $1', [campaignId]);
    return { deleted: true };
  }

  async removeCandidate(
    userId: string,
    campaignId: string,
    candidateId: string,
  ) {
    await this.getScoped(userId, campaignId);
    const client = await this.pool.connect();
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

  async publish(userId: string, campaignId: string) {
    const campaign = await this.getScoped(userId, campaignId);
    if (campaign.status !== 'draft') {
      throw new BadRequestException('Campaign is not a draft');
    }

    const questions = await this.pool.query(
      `SELECT 1 FROM campaign_questions WHERE campaign_id = $1 LIMIT 1`,
      [campaignId],
    );
    if (!questions.rows[0]) {
      throw new BadRequestException(
        'Add at least one interview question before publishing',
      );
    }

    if (await this.cvImport.hasPendingImports(campaignId)) {
      throw new BadRequestException(
        'Confirm or remove pending CV imports before publishing',
      );
    }

    const result = await this.pool.query(
      `UPDATE campaigns SET status = 'published' WHERE id = $1 RETURNING *`,
      [campaignId],
    );
    this.logger.log(`Campaign ${campaignId} published by ${userId}`);
    return result.rows[0];
  }

  async addCandidate(
    userId: string,
    campaignId: string,
    dto: AddCampaignCandidateDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    const client = await this.pool.connect();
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
         VALUES ($1, $2)
         ON CONFLICT (campaign_id, candidate_id) DO UPDATE SET campaign_id = EXCLUDED.campaign_id
         RETURNING *`,
        [campaignId, candidate.rows[0].id],
      );
      await client.query('COMMIT');
      return { ...attached.rows[0], candidate: candidate.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listCandidates(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    const result = await this.pool.query(
      `SELECT cc.*, c.email, c.full_name, c.phone, c.user_id,
              cv.original_filename AS cv_filename,
              i.token AS invite_token, i.status AS invite_status,
              i.session_id, i.expires_at AS invite_expires_at
       FROM campaign_candidates cc
       JOIN candidates c ON c.id = cc.candidate_id
       LEFT JOIN cv_documents cv ON cv.id = cc.cv_document_id
       LEFT JOIN LATERAL (
         SELECT token, status, session_id, expires_at FROM invites
         WHERE campaign_id = cc.campaign_id AND candidate_id = cc.candidate_id
         ORDER BY created_at DESC LIMIT 1
       ) i ON TRUE
       WHERE cc.campaign_id = $1 ORDER BY c.created_at DESC`,
      [campaignId],
    );
    return result.rows;
  }

  async attachCv(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: AttachCampaignCvDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    const result = await this.pool.query(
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
    await this.pool.query(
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
    const client = await this.pool.connect();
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

  private async assertCampaignCandidate(
    campaignId: string,
    candidateId: string,
  ) {
    const result = await this.pool.query(
      `SELECT 1 FROM campaign_candidates WHERE campaign_id = $1 AND candidate_id = $2`,
      [campaignId, candidateId],
    );
    if (!result.rows[0]) {
      throw new NotFoundException('Candidate is not part of this campaign');
    }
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

    const client = await this.pool.connect();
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
          dto.file_size,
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
          size: dto.file_size,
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

  createImportBatch(userId: string, campaignId: string) {
    return this.cvImport.createBatch(userId, campaignId);
  }

  getImportBatch(userId: string, campaignId: string, batchId: string) {
    return this.cvImport.getBatch(userId, campaignId, batchId);
  }

  listImportItems(userId: string, campaignId: string) {
    return this.cvImport.listItems(userId, campaignId);
  }

  requestImportUpload(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: RequestImportCvUploadDto,
  ) {
    return this.cvImport.requestUploadUrl(userId, campaignId, batchId, dto);
  }

  confirmImportUpload(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: ConfirmImportCvUploadDto,
  ) {
    return this.cvImport.confirmUpload(userId, campaignId, batchId, dto);
  }

  updateImportDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    return this.cvImport.updateDraft(userId, campaignId, itemId, dto);
  }

  confirmImportDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    return this.cvImport.confirmDraft(userId, campaignId, itemId, dto);
  }

  removeImportItem(userId: string, campaignId: string, itemId: string) {
    return this.cvImport.removeItem(userId, campaignId, itemId);
  }
}
