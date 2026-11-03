import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JDService } from '../job-descriptions/jd.service';
import { CampaignRepository, PageQuery } from '../database';
import { CvImportService } from './cv-import.service';
import { CampaignQuestionsService } from './campaign-questions.service';
import { CampaignCandidatesService } from './campaign-candidates.service';
import { HrEventsGateway } from '../realtime/hr-events.gateway';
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
import { UpdateJobDescriptionDto } from '../job-descriptions/dto';
import { CampaignRow } from '../database/repositories/campaign.repository';
import { PaginatedResponse } from '../history/interfaces';

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    private readonly campaignRepo: CampaignRepository,
    private readonly cvImport: CvImportService,
    private readonly questions: CampaignQuestionsService,
    private readonly candidates: CampaignCandidatesService,
    private readonly jdService: JDService,
    private readonly hrEvents: HrEventsGateway,
  ) {}

  private async assertMember(userId: string, orgId: string) {
    if (!(await this.campaignRepo.isOrgMember(userId, orgId))) {
      throw new ForbiddenException('Organization access denied');
    }
  }

  private async getScoped(userId: string, campaignId: string) {
    const campaign = await this.campaignRepo.findScoped(userId, campaignId);
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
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
    return this.campaignRepo.create({
      organizationId: dto.organization_id,
      title: dto.title,
      jobDescriptionId: dto.job_description_id,
      languagePreference: dto.language_preference,
      expiresAt: dto.expires_at,
      screenRecordOptional: dto.screen_record_optional,
      createdBy: userId,
    });
  }

  async getJd(userId: string, campaignId: string) {
    const campaign = await this.getScoped(userId, campaignId);
    if (!campaign.job_description_id) {
      throw new NotFoundException('No job description linked to this campaign');
    }
    return this.jdService.getJobDescription(campaign.job_description_id);
  }

  async updateJd(
    userId: string,
    campaignId: string,
    dto: UpdateJobDescriptionDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    if (!campaign.job_description_id) {
      throw new NotFoundException('No job description linked to this campaign');
    }
    return this.jdService.updateJobDescription(
      userId,
      campaign.job_description_id,
      dto,
    );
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

  proposeCustomQuestions(userId: string, campaignId: string) {
    return this.questions.proposeCustomQuestions(userId, campaignId);
  }

  getAiQuestionProposalsStatus(userId: string, campaignId: string) {
    return this.questions.getAiQuestionProposalsStatus(userId, campaignId);
  }

  async list(
    userId: string,
    orgId: string,
    page: number = 1,
    pageSize: number = 10,
  ): Promise<PaginatedResponse<CampaignRow>> {
    await this.assertMember(userId, orgId);
    const { items, total } = await this.campaignRepo.findByOrg(
      orgId,
      page,
      pageSize,
    );
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  get(userId: string, campaignId: string) {
    return this.getScoped(userId, campaignId);
  }

  async update(userId: string, campaignId: string, dto: UpdateCampaignDto) {
    const campaign = await this.getScoped(userId, campaignId);
    if (campaign.status !== 'draft') {
      throw new BadRequestException('Only draft campaigns can be edited');
    }
    return this.campaignRepo.update(campaignId, {
      title: dto.title ?? undefined,
      job_description_id: dto.job_description_id ?? undefined,
      language_preference: dto.language_preference ?? undefined,
      expires_at: dto.expires_at ? new Date(dto.expires_at) : undefined,
      screen_record_optional: dto.screen_record_optional ?? undefined,
    });
  }

  async remove(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    if (await this.campaignRepo.hasActiveInvites(campaignId)) {
      throw new BadRequestException(
        'Cannot delete a campaign with an interview in progress',
      );
    }
    await this.campaignRepo.delete(campaignId);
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

    if (!(await this.campaignRepo.hasQuestions(campaignId))) {
      throw new BadRequestException(
        'Add at least one interview question before publishing',
      );
    }

    if (await this.cvImport.hasPendingImports(campaignId)) {
      throw new BadRequestException(
        'Confirm or remove pending CV imports before publishing',
      );
    }

    const result = await this.campaignRepo.publish(campaignId);
    this.logger.log(`Campaign ${campaignId} published by ${userId}`);

    // Emit real-time update to clients so they can invalidate queries
    this.hrEvents.emitCampaignUpdated({
      campaignId,
      status: result.status,
      updatedAt: result.created_at.toISOString(),
      updatedBy: userId,
    });

    return result;
  }

  addCandidate(
    userId: string,
    campaignId: string,
    dto: AddCampaignCandidateDto,
  ) {
    return this.candidates.addCandidate(userId, campaignId, dto);
  }

  listCandidates(userId: string, campaignId: string, page: PageQuery = {}) {
    return this.candidates.listCandidates(userId, campaignId, page);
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
