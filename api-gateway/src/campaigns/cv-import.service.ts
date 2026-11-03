import {
  BadRequestException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FileService } from '../files/file.service';
import { MAX_CV_UPLOAD_BYTES } from '../files/uploaded-object';
import { OutboxService } from '../outbox/outbox.service';
import {
  CampaignRepository,
  CandidateRepository,
  CvImportRepository,
  CvRepository,
  TransactionManager,
} from '../database';
import {
  ConfirmImportCvUploadDto,
  ConfirmImportDraftDto,
  RequestImportCvUploadDto,
} from './dto';
import { assertCampaignNotExpired } from './campaign-expiration';

@Injectable()
export class CvImportService {
  private readonly logger = new Logger(CvImportService.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly campaignRepo: CampaignRepository,
    private readonly cvRepo: CvRepository,
    private readonly candidateRepo: CandidateRepository,
    private readonly importRepo: CvImportRepository,
    private readonly files: FileService,
    private readonly outbox: OutboxService,
  ) {}

  private async assertCampaignAccess(userId: string, campaignId: string) {
    const campaign = await this.campaignRepo.findScoped(userId, campaignId);
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  async createBatch(userId: string, campaignId: string) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    if (campaign.status !== 'draft' && campaign.status !== 'published') {
      throw new BadRequestException(
        'CV import is only allowed for draft or published campaigns',
      );
    }
    const batch = await this.importRepo.createBatchIfCampaignActive({
      campaignId,
      organizationId: campaign.organization_id,
      createdBy: userId,
    });
    if (!batch) throw new GoneException('Campaign has expired');
    return batch;
  }

  async getBatch(userId: string, campaignId: string, batchId: string) {
    await this.assertCampaignAccess(userId, campaignId);
    const batch = await this.importRepo.findBatch(batchId, campaignId);
    if (!batch) throw new NotFoundException('Import batch not found');

    const items = await this.importRepo.listItemsByBatch(batchId);
    return { ...batch, items };
  }

  async removeItem(userId: string, campaignId: string, itemId: string) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    const row = await this.importRepo.findItemWithDocumentPath(
      itemId,
      campaignId,
    );
    if (!row) throw new NotFoundException('Import item not found');
    if (row.status === 'confirmed') {
      throw new BadRequestException(
        'Confirmed CVs must be removed from the candidate list',
      );
    }

    const deleteObject = await this.tx.execute(async (client) => {
      await this.importRepo.deleteItem(client, itemId);
      if (!row.cv_document_id) return true;
      return this.cvRepo.deleteIfOrphaned(row.cv_document_id, client);
    });

    if (deleteObject) {
      const minioPath =
        row.minio_path ??
        (row.file_id
          ? this.files.buildImportBatchMinioPath(
              campaign.organization_id,
              row.batch_id,
              row.file_id,
            )
          : null);
      if (minioPath) await this.files.deleteObject(minioPath);
    }

    return { deleted: true };
  }

  async requestUploadUrl(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: RequestImportCvUploadDto,
  ) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    if (!(await this.importRepo.isBatchOpen(batchId, campaignId))) {
      throw new NotFoundException('Open import batch not found');
    }
    if (dto.file_size > MAX_CV_UPLOAD_BYTES) {
      throw new BadRequestException('File exceeds 10MB limit');
    }

    const presigned = await this.files.generateImportBatchUploadUrl(
      campaign.organization_id,
      batchId,
    );

    const item = await this.importRepo.createPendingUploadItemIfCampaignActive({
      batchId,
      campaignId,
      fileId: presigned.file_id,
      originalFilename: dto.filename,
    });
    if (!item) throw new GoneException('Campaign has expired');

    return {
      ...presigned,
      import_item_id: item.id,
    };
  }

  async confirmUpload(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: ConfirmImportCvUploadDto,
  ) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    const item = await this.importRepo.findItemInBatch(
      dto.import_item_id,
      batchId,
      campaignId,
    );
    if (!item) {
      throw new NotFoundException('Import item not found');
    }
    if (item.file_id !== dto.file_id) {
      throw new BadRequestException('file_id does not match import item');
    }

    const minioPath = this.files.buildImportBatchMinioPath(
      campaign.organization_id,
      batchId,
      dto.file_id,
    );
    const { size } = await this.files.verifyUpload(minioPath);

    return this.tx.execute(async (client) => {
      await this.cvRepo.insertProcessingDocument(client, {
        id: dto.file_id,
        userId,
        organizationId: campaign.organization_id,
        minioPath,
        originalFilename: dto.original_filename,
        fileSize: size,
      });

      await this.importRepo.markItemExtracting(
        client,
        dto.import_item_id,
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
          importItemId: dto.import_item_id,
          campaignId,
        },
      });

      this.logger.log(
        `Import CV confirmed item=${dto.import_item_id} file=${dto.file_id}`,
      );
      return { import_item_id: dto.import_item_id, file_id: dto.file_id };
    });
  }

  async listItems(userId: string, campaignId: string) {
    await this.assertCampaignAccess(userId, campaignId);
    return this.importRepo.listItemsByCampaign(campaignId);
  }

  async updateDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    await this.assertCampaignAccess(userId, campaignId);
    const row = await this.importRepo.updateDraftFields({
      itemId,
      campaignId,
      email: dto.email,
      fullName: dto.full_name,
      phone: dto.phone ?? null,
    });
    if (!row) {
      throw new NotFoundException('Import item not found or not editable');
    }
    return row;
  }

  async confirmDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    const item = await this.importRepo.findItem(itemId, campaignId);
    if (!item) throw new NotFoundException('Import item not found');
    if (!['needs_review', 'ready', 'duplicate'].includes(item.status)) {
      throw new BadRequestException('Import item cannot be confirmed yet');
    }

    const email = dto.email.trim().toLowerCase();
    const fullName = dto.full_name.trim();
    const phone = dto.phone?.trim() ?? null;

    return this.tx.execute(async (client) => {
      const duplicate = await this.candidateRepo.existsInCampaign(
        campaignId,
        email,
        item.candidate_id,
        client,
      );
      if (duplicate) {
        // Written inside the transaction, so it is rolled back when the
        // exception below propagates (same net effect as before).
        await this.importRepo.markItemDuplicate(client, itemId);
        throw new BadRequestException(
          'A candidate with this email is already in the campaign',
        );
      }

      const candidate = await this.candidateRepo.upsert(
        {
          organizationId: campaign.organization_id,
          email,
          fullName,
          phone,
        },
        client,
      );

      const attached = await this.candidateRepo.linkToCampaignIfActive(client, {
        campaignId,
        candidateId: candidate.id,
        cvDocumentId: item.cv_document_id,
      });
      if (!attached) {
        throw new GoneException('Campaign has expired');
      }

      if (item.cv_document_id) {
        await this.cvRepo.assignOwner(
          item.cv_document_id,
          campaign.organization_id,
          candidate.id,
          client,
        );
      }

      return this.importRepo.markItemConfirmed(client, {
        itemId,
        candidateId: candidate.id,
        email,
        fullName,
        phone,
      });
    });
  }

  async hasPendingImports(campaignId: string): Promise<boolean> {
    return this.importRepo.hasPendingImports(campaignId);
  }
}
