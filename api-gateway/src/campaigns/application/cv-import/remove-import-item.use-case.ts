import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CampaignRepository,
  CvImportRepository,
  CvRepository,
  TransactionManager,
} from '../../../database';
import { FileService } from '../../../files/file.service';
import {
  importObjectPathToDelete,
  isConfirmedImportItem,
} from '../../domain/cv-import-rules';
import { requireScopedCampaign } from '../scoped-campaign';

/**
 * Remove an unconfirmed import item. The row (and the CV document when it
 * became orphaned) is deleted in one transaction; the MinIO object is removed
 * only AFTER the transaction committed.
 */
@Injectable()
export class RemoveImportItemUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly campaigns: CampaignRepository,
    private readonly cvs: CvRepository,
    private readonly imports: CvImportRepository,
    private readonly files: FileService,
  ) {}

  async execute(userId: string, campaignId: string, itemId: string) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    const row = await this.imports.findItemWithDocumentPath(itemId, campaignId);
    if (!row) throw new NotFoundException('Import item not found');
    if (isConfirmedImportItem(row.status)) {
      throw new BadRequestException(
        'Confirmed CVs must be removed from the candidate list',
      );
    }

    const deleteObject = await this.tx.execute(async (client) => {
      await this.imports.deleteItem(client, itemId);
      if (!row.cv_document_id) return true;
      return this.cvs.deleteIfOrphaned(row.cv_document_id, client);
    });

    if (deleteObject) {
      const minioPath = importObjectPathToDelete(row, (fileId) =>
        this.files.buildImportBatchMinioPath(
          campaign.organization_id,
          row.batch_id,
          fileId,
        ),
      );
      if (minioPath) await this.files.deleteObject(minioPath);
    }

    return { deleted: true };
  }
}
