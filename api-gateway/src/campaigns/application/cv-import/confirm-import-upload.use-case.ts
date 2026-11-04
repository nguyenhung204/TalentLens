import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CampaignRepository,
  CvImportRepository,
  CvRepository,
  TransactionManager,
} from '../../../database';
import { FileService } from '../../../files/file.service';
import { OutboxService } from '../../../outbox/outbox.service';
import { assertCampaignNotExpired } from '../../campaign-expiration';
import { ConfirmImportCvUploadDto } from '../../dto';
import { requireScopedCampaign } from '../scoped-campaign';

/**
 * Confirm an uploaded import CV. The MinIO object is verified BEFORE the
 * transaction; the cv_documents row, the item status and the `cv.uploaded`
 * outbox event are written inside one transaction.
 */
@Injectable()
export class ConfirmImportUploadUseCase {
  private readonly logger = new Logger(ConfirmImportUploadUseCase.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly campaigns: CampaignRepository,
    private readonly cvs: CvRepository,
    private readonly imports: CvImportRepository,
    private readonly files: FileService,
    private readonly outbox: OutboxService,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: ConfirmImportCvUploadDto,
  ) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    assertCampaignNotExpired(campaign.expires_at);
    const item = await this.imports.findItemInBatch(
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
      await this.cvs.insertProcessingDocument(client, {
        id: dto.file_id,
        userId,
        organizationId: campaign.organization_id,
        minioPath,
        originalFilename: dto.original_filename,
        fileSize: size,
      });

      await this.imports.markItemExtracting(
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
}
