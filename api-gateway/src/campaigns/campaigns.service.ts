import { Injectable } from '@nestjs/common';
import { CvImportService } from './cv-import.service';
import { CampaignQuestionsService } from './campaign-questions.service';
import { CampaignCandidatesService } from './campaign-candidates.service';
import {
  CreateCampaignDto,
  CreateCampaignWithJdDto,
  UpdateCampaignDto,
} from './dto';
import { UpdateJobDescriptionDto } from '../job-descriptions/dto';
import { CreateCampaignUseCase } from './application/create-campaign.use-case';
import { GetCampaignJdUseCase } from './application/get-campaign-jd.use-case';
import { UpdateCampaignJdUseCase } from './application/update-campaign-jd.use-case';
import { ListCampaignsUseCase } from './application/list-campaigns.use-case';
import { GetCampaignUseCase } from './application/get-campaign.use-case';
import { UpdateCampaignUseCase } from './application/update-campaign.use-case';
import { RemoveCampaignUseCase } from './application/remove-campaign.use-case';
import { PublishCampaignUseCase } from './application/publish-campaign.use-case';

/** Pass-through signatures are taken from the sub-service so they cannot drift. */
type CandidateArgs<K extends keyof CampaignCandidatesService> = Parameters<
  CampaignCandidatesService[K]
>;
type ImportArgs<K extends keyof CvImportService> = Parameters<
  CvImportService[K]
>;
type QuestionArgs<K extends keyof CampaignQuestionsService> = Parameters<
  CampaignQuestionsService[K]
>;

/** Facade kept for the controller: every method delegates to a use-case or a sub-service. */
@Injectable()
export class CampaignsService {
  constructor(
    private readonly createCampaign: CreateCampaignUseCase,
    private readonly getCampaignJd: GetCampaignJdUseCase,
    private readonly updateCampaignJd: UpdateCampaignJdUseCase,
    private readonly listCampaigns: ListCampaignsUseCase,
    private readonly getCampaign: GetCampaignUseCase,
    private readonly updateCampaign: UpdateCampaignUseCase,
    private readonly removeCampaign: RemoveCampaignUseCase,
    private readonly publishCampaign: PublishCampaignUseCase,
    private readonly cvImport: CvImportService,
    private readonly questions: CampaignQuestionsService,
    private readonly candidates: CampaignCandidatesService,
  ) {}

  // --- campaign use-cases ---
  createWithJd(userId: string, dto: CreateCampaignWithJdDto) {
    return this.createCampaign.executeWithJd(userId, dto);
  }
  create(userId: string, dto: CreateCampaignDto) {
    return this.createCampaign.execute(userId, dto);
  }
  getJd(userId: string, campaignId: string) {
    return this.getCampaignJd.execute(userId, campaignId);
  }
  updateJd(userId: string, campaignId: string, dto: UpdateJobDescriptionDto) {
    return this.updateCampaignJd.execute(userId, campaignId, dto);
  }
  list(userId: string, orgId: string, page = 1, pageSize = 10) {
    return this.listCampaigns.execute(userId, orgId, page, pageSize);
  }
  get(userId: string, campaignId: string) {
    return this.getCampaign.execute(userId, campaignId);
  }
  update(userId: string, campaignId: string, dto: UpdateCampaignDto) {
    return this.updateCampaign.execute(userId, campaignId, dto);
  }
  remove(userId: string, campaignId: string) {
    return this.removeCampaign.execute(userId, campaignId);
  }
  publish(userId: string, campaignId: string) {
    return this.publishCampaign.execute(userId, campaignId);
  }

  // --- CampaignQuestionsService ---
  listQuestions(...a: QuestionArgs<'listQuestions'>) {
    return this.questions.listQuestions(...a);
  }
  replaceQuestions(...a: QuestionArgs<'replaceQuestions'>) {
    return this.questions.replaceQuestions(...a);
  }
  recommendQuestions(...a: QuestionArgs<'recommendQuestions'>) {
    return this.questions.recommendQuestions(...a);
  }
  proposeCustomQuestions(...a: QuestionArgs<'proposeCustomQuestions'>) {
    return this.questions.proposeCustomQuestions(...a);
  }
  getAiQuestionProposalsStatus(
    ...a: QuestionArgs<'getAiQuestionProposalsStatus'>
  ) {
    return this.questions.getAiQuestionProposalsStatus(...a);
  }

  // --- CampaignCandidatesService ---
  addCandidate(...a: CandidateArgs<'addCandidate'>) {
    return this.candidates.addCandidate(...a);
  }
  listCandidates(...a: CandidateArgs<'listCandidates'>) {
    return this.candidates.listCandidates(...a);
  }
  removeCandidate(...a: CandidateArgs<'removeCandidate'>) {
    return this.candidates.removeCandidate(...a);
  }
  attachCv(...a: CandidateArgs<'attachCv'>) {
    return this.candidates.attachCv(...a);
  }
  removeCandidateCv(...a: CandidateArgs<'removeCandidateCv'>) {
    return this.candidates.removeCandidateCv(...a);
  }
  requestCandidateCvUpload(...a: CandidateArgs<'requestCandidateCvUpload'>) {
    return this.candidates.requestCandidateCvUpload(...a);
  }
  confirmCandidateCvUpload(...a: CandidateArgs<'confirmCandidateCvUpload'>) {
    return this.candidates.confirmCandidateCvUpload(...a);
  }

  // --- CvImportService ---
  createImportBatch(...a: ImportArgs<'createBatch'>) {
    return this.cvImport.createBatch(...a);
  }
  getImportBatch(...a: ImportArgs<'getBatch'>) {
    return this.cvImport.getBatch(...a);
  }
  listImportItems(...a: ImportArgs<'listItems'>) {
    return this.cvImport.listItems(...a);
  }
  requestImportUpload(...a: ImportArgs<'requestUploadUrl'>) {
    return this.cvImport.requestUploadUrl(...a);
  }
  confirmImportUpload(...a: ImportArgs<'confirmUpload'>) {
    return this.cvImport.confirmUpload(...a);
  }
  updateImportDraft(...a: ImportArgs<'updateDraft'>) {
    return this.cvImport.updateDraft(...a);
  }
  confirmImportDraft(...a: ImportArgs<'confirmDraft'>) {
    return this.cvImport.confirmDraft(...a);
  }
  removeImportItem(...a: ImportArgs<'removeItem'>) {
    return this.cvImport.removeItem(...a);
  }
}
