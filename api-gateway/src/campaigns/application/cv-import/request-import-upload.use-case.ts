import {
  BadRequestException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CampaignRepository, CvImportRepository } from '../../../database';
import { FileService } from '../../../files/file.service';
import { MAX_CV_UPLOAD_BYTES } from '../../../files/uploaded-object';
import { assertCampaignNotExpired } from '../../campaign-expiration';
import { RequestImportCvUploadDto } from '../../dto';
import { requireScopedCampaign } from '../scoped-campaign';

/** Presign a CV upload into an open import batch and record the pending item. */
@Injectable()
export class RequestImportUploadUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly imports: CvImportRepository,
    private readonly files: FileService,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: RequestImportCvUploadDto,
  ) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    assertCampaignNotExpired(campaign.expires_at);
    if (!(await this.imports.isBatchOpen(batchId, campaignId))) {
      throw new NotFoundException('Open import batch not found');
    }
    if (dto.file_size > MAX_CV_UPLOAD_BYTES) {
      throw new BadRequestException('File exceeds 10MB limit');
    }

    const presigned = await this.files.generateImportBatchUploadUrl(
      campaign.organization_id,
      batchId,
    );

    const item = await this.imports.createPendingUploadItemIfCampaignActive({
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
}
