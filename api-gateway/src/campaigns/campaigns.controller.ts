import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { CampaignsService } from './campaigns.service';
import { pageParam } from '../common/page-param';
import { UpdateJobDescriptionDto } from '../job-descriptions/dto';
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

/** Upper bound for `pageSize` on the campaign list (frontend fetches whole lists). */
export const CAMPAIGN_LIST_MAX_PAGE_SIZE = 500;

function clampInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = raw ? parseInt(raw, 10) : NaN;
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

@Controller('campaigns')
@UseGuards(RolesGuard)
@Roles(Role.Recruiter)
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Post()
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateCampaignDto) {
    return this.campaigns.create(user.sub, dto);
  }

  @Post('with-jd')
  createWithJd(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateCampaignWithJdDto,
  ) {
    return this.campaigns.createWithJd(user.sub, dto);
  }

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query('organization_id') orgId: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const pageNum = clampInt(page, 1, 1, Number.MAX_SAFE_INTEGER);
    const limit = clampInt(pageSize, 10, 1, CAMPAIGN_LIST_MAX_PAGE_SIZE);
    return this.campaigns.list(user.sub, orgId, pageNum, limit);
  }

  @Get(':campaignId/jd')
  getJd(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.getJd(user.sub, campaignId);
  }

  @Patch(':campaignId/jd')
  updateJd(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Body() dto: UpdateJobDescriptionDto,
  ) {
    return this.campaigns.updateJd(user.sub, campaignId, dto);
  }

  @Get(':campaignId/questions/recommendations')
  recommendQuestions(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Query('limit') limit?: string,
  ) {
    return this.campaigns.recommendQuestions(
      user.sub,
      campaignId,
      limit ? Number(limit) : 20,
    );
  }

  @Post(':campaignId/questions/ai-propose')
  proposeQuestions(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.proposeCustomQuestions(user.sub, campaignId);
  }

  @Get(':campaignId/questions/ai-propose-status')
  proposeQuestionsStatus(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.getAiQuestionProposalsStatus(user.sub, campaignId);
  }

  @Get(':campaignId/questions')
  listQuestions(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.listQuestions(user.sub, campaignId);
  }

  @Put(':campaignId/questions')
  replaceQuestions(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Body() dto: ReplaceCampaignQuestionsDto,
  ) {
    return this.campaigns.replaceQuestions(user.sub, campaignId, dto);
  }

  @Get(':campaignId/cv-import/items')
  listImportItems(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.listImportItems(user.sub, campaignId);
  }

  @Post(':campaignId/cv-import/batches')
  createImportBatch(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
  ) {
    return this.campaigns.createImportBatch(user.sub, campaignId);
  }

  @Get(':campaignId/cv-import/batches/:batchId')
  getImportBatch(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('batchId') batchId: string,
  ) {
    return this.campaigns.getImportBatch(user.sub, campaignId, batchId);
  }

  @Post(':campaignId/cv-import/batches/:batchId/upload-url')
  requestImportUpload(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('batchId') batchId: string,
    @Body() dto: RequestImportCvUploadDto,
  ) {
    return this.campaigns.requestImportUpload(
      user.sub,
      campaignId,
      batchId,
      dto,
    );
  }

  @Post(':campaignId/cv-import/batches/:batchId/confirm')
  confirmImportUpload(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('batchId') batchId: string,
    @Body() dto: ConfirmImportCvUploadDto,
  ) {
    return this.campaigns.confirmImportUpload(
      user.sub,
      campaignId,
      batchId,
      dto,
    );
  }

  @Patch(':campaignId/cv-import/items/:itemId')
  updateImportDraft(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('itemId') itemId: string,
    @Body() dto: ConfirmImportDraftDto,
  ) {
    return this.campaigns.updateImportDraft(user.sub, campaignId, itemId, dto);
  }

  @Delete(':campaignId/cv-import/items/:itemId')
  removeImportItem(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('itemId') itemId: string,
  ) {
    return this.campaigns.removeImportItem(user.sub, campaignId, itemId);
  }

  @Post(':campaignId/cv-import/items/:itemId/confirm')
  confirmImportDraft(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('itemId') itemId: string,
    @Body() dto: ConfirmImportDraftDto,
  ) {
    return this.campaigns.confirmImportDraft(user.sub, campaignId, itemId, dto);
  }

  @Get(':campaignId')
  get(@CurrentUser() user: JwtPayload, @Param('campaignId') id: string) {
    return this.campaigns.get(user.sub, id);
  }

  @Patch(':campaignId')
  update(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') id: string,
    @Body() dto: UpdateCampaignDto,
  ) {
    return this.campaigns.update(user.sub, id, dto);
  }

  @Delete(':campaignId')
  remove(@CurrentUser() user: JwtPayload, @Param('campaignId') id: string) {
    return this.campaigns.remove(user.sub, id);
  }

  @Post(':campaignId/publish')
  publish(@CurrentUser() user: JwtPayload, @Param('campaignId') id: string) {
    return this.campaigns.publish(user.sub, id);
  }

  @Post(':campaignId/candidates')
  addCandidate(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') id: string,
    @Body() dto: AddCampaignCandidateDto,
  ) {
    return this.campaigns.addCandidate(user.sub, id, dto);
  }

  @Get(':campaignId/candidates')
  listCandidates(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') id: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.campaigns.listCandidates(user.sub, id, {
      limit: pageParam(limit),
      offset: pageParam(offset),
    });
  }

  @Post(':campaignId/candidates/:candidateId/cv')
  attachCv(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('candidateId') candidateId: string,
    @Body() dto: AttachCampaignCvDto,
  ) {
    return this.campaigns.attachCv(user.sub, campaignId, candidateId, dto);
  }

  @Delete(':campaignId/candidates/:candidateId')
  removeCandidate(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('candidateId') candidateId: string,
  ) {
    return this.campaigns.removeCandidate(user.sub, campaignId, candidateId);
  }

  @Delete(':campaignId/candidates/:candidateId/cv')
  removeCandidateCv(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('candidateId') candidateId: string,
  ) {
    return this.campaigns.removeCandidateCv(user.sub, campaignId, candidateId);
  }

  @Post(':campaignId/candidates/:candidateId/cv/upload-url')
  requestCandidateCvUpload(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('candidateId') candidateId: string,
    @Body() dto: RequestCandidateCvUploadDto,
  ) {
    return this.campaigns.requestCandidateCvUpload(
      user.sub,
      campaignId,
      candidateId,
      dto,
    );
  }

  @Post(':campaignId/candidates/:candidateId/cv/confirm')
  confirmCandidateCvUpload(
    @CurrentUser() user: JwtPayload,
    @Param('campaignId') campaignId: string,
    @Param('candidateId') candidateId: string,
    @Body() dto: ConfirmCandidateCvUploadDto,
  ) {
    return this.campaigns.confirmCandidateCvUpload(
      user.sub,
      campaignId,
      candidateId,
      dto,
    );
  }
}
