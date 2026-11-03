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
  CampaignRepository,
  CandidateRepository,
  CvRepository,
  PageBounds,
  PageQuery,
  TransactionManager,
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
    private readonly tx: TransactionManager,
    private readonly campaignRepo: CampaignRepository,
    private readonly candidateRepo: CandidateRepository,
    private readonly cvRepo: CvRepository,
    private readonly files: FileService,
    private readonly outbox: OutboxService,
  ) {}

  private async getScoped(userId: string, campaignId: string) {
    const campaign = await this.campaignRepo.findScoped(userId, campaignId);
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  private async assertCampaignCandidate(
    campaignId: string,
    candidateId: string,
  ) {
    if (!(await this.candidateRepo.isInCampaign(campaignId, candidateId))) {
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
    return this.tx.execute(async (client) => {
      const candidate = await this.candidateRepo.upsertLowercasingEmail(
        {
          organizationId: campaign.organization_id,
          email: dto.email,
          fullName: dto.full_name,
          phone: dto.phone ?? null,
        },
        client,
      );
      const attached = await this.candidateRepo.attachToCampaignIfActive(
        client,
        campaignId,
        candidate.id,
      );
      if (!attached) {
        throw new GoneException('Campaign has expired');
      }
      return { ...attached, candidate };
    });
  }

  async listCandidates(
    userId: string,
    campaignId: string,
    pageQuery: PageQuery = {},
  ) {
    await this.getScoped(userId, campaignId);
    const { limit, offset } = resolvePage(pageQuery, CANDIDATE_LIST_PAGE);
    return this.candidateRepo.listRoster(campaignId, limit, offset);
  }

  async removeCandidate(
    userId: string,
    campaignId: string,
    candidateId: string,
  ) {
    await this.getScoped(userId, campaignId);
    return this.tx.execute(async (client) => {
      const isMember = await this.candidateRepo.lockMembership(
        client,
        campaignId,
        candidateId,
      );
      if (!isMember) {
        throw new NotFoundException('Candidate is not part of this campaign');
      }

      if (
        await this.candidateRepo.hasInProgressInvite(
          client,
          campaignId,
          candidateId,
        )
      ) {
        throw new BadRequestException(
          'Cannot remove a candidate with an interview in progress',
        );
      }

      await this.candidateRepo.deleteInvites(client, campaignId, candidateId);
      await this.candidateRepo.removeFromCampaign(
        campaignId,
        candidateId,
        client,
      );
      return { deleted: true };
    });
  }

  async attachCv(
    userId: string,
    campaignId: string,
    candidateId: string,
    dto: AttachCampaignCvDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    const attached = await this.candidateRepo.attachCvScopedToOrg({
      campaignId,
      candidateId,
      cvDocumentId: dto.cv_document_id,
      organizationId: campaign.organization_id,
    });
    if (!attached) {
      throw new NotFoundException('Campaign candidate or CV not found');
    }
    await this.cvRepo.assignOwner(
      dto.cv_document_id,
      campaign.organization_id,
      candidateId,
    );
    return attached;
  }

  async removeCandidateCv(
    userId: string,
    campaignId: string,
    candidateId: string,
  ) {
    await this.getScoped(userId, campaignId);
    const removed = await this.tx.execute(async (client) => {
      const row = await this.candidateRepo.lockMembershipWithCv(
        client,
        campaignId,
        candidateId,
      );
      if (!row) {
        throw new NotFoundException('Candidate is not part of this campaign');
      }
      if (!row.cv_document_id) {
        throw new NotFoundException('Candidate CV not found');
      }

      if (
        await this.cvRepo.isUsedByInterviewSession(client, row.cv_document_id)
      ) {
        throw new BadRequestException(
          'Cannot delete a CV that is already used by an interview',
        );
      }

      await this.candidateRepo.setCv(client, campaignId, candidateId, null);
      const deleted = await this.cvRepo.deleteIfUnlinked(
        client,
        row.cv_document_id,
      );
      return {
        documentDeleted: Boolean(deleted),
        minioPath: deleted?.minio_path ?? null,
      };
    });

    if (removed.documentDeleted && removed.minioPath) {
      await this.files.deleteObject(removed.minioPath);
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

    return this.tx.execute(async (client) => {
      await this.cvRepo.upsertProcessingDocumentForCandidate(client, {
        id: dto.file_id,
        userId,
        organizationId: campaign.organization_id,
        candidateId,
        minioPath,
        originalFilename: dto.original_filename,
        fileSize: size,
      });

      await this.candidateRepo.setCv(
        client,
        campaignId,
        candidateId,
        dto.file_id,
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

      this.logger.log(
        `CV ${dto.file_id} uploaded for candidate ${candidateId} in campaign ${campaignId}`,
      );
      return { file_id: dto.file_id, minio_path: minioPath };
    });
  }
}
