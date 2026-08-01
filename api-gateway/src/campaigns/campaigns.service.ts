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
import { PG_POOL } from '../interviews/pg.provider';
import { CvImportService } from './cv-import.service';
import { CampaignQuestionsService } from './campaign-questions.service';
import { CampaignCandidatesService } from './campaign-candidates.service';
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
    private readonly cvImport: CvImportService,
    private readonly questions: CampaignQuestionsService,
    private readonly candidates: CampaignCandidatesService,
    private readonly jdService: JDService,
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

  listQuestions(userId: string, campaignId: string) {
    return this.questions.listQuestions(userId, campaignId);
  }

  replaceQuestions(
    userId: string,
    campaignId: string,
    dto: ReplaceCampaignQuestionsDto,
  ) {
    return this.questions.replaceQuestions(userId, campaignId, dto);
  }

  recommendQuestions(userId: string, campaignId: string, limit = 20) {
    return this.questions.recommendQuestions(userId, campaignId, limit);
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

  removeCandidate(userId: string, campaignId: string, candidateId: string) {
    return this.candidates.removeCandidate(userId, campaignId, candidateId);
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

  addCandidate(
    userId: string,
    campaignId: string,
    dto: AddCampaignCandidateDto,
  ) {
    return this.candidates.addCandidate(userId, campaignId, dto);
  }

  listCandidates(userId: string, campaignId: string) {
    return this.candidates.listCandidates(userId, campaignId);
  }

  attachCv(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: AttachCampaignCvDto,
  ) {
    return this.candidates.attachCv(userId, campaignId, candidateId, dto);
  }

  removeCandidateCv(userId: string, campaignId: string, candidateId: string) {
    return this.candidates.removeCandidateCv(userId, campaignId, candidateId);
  }

  requestCandidateCvUpload(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: RequestCandidateCvUploadDto,
  ) {
    return this.candidates.requestCandidateCvUpload(
      userId,
      campaignId,
      candidateId,
      dto,
    );
  }

  confirmCandidateCvUpload(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: ConfirmCandidateCvUploadDto,
  ) {
    return this.candidates.confirmCandidateCvUpload(
      userId,
      campaignId,
      candidateId,
      dto,
    );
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
