import { Injectable } from '@nestjs/common';
import { CvImportRepository } from '../database';
import {
  ConfirmImportCvUploadDto,
  ConfirmImportDraftDto,
  RequestImportCvUploadDto,
} from './dto';
import { CreateImportBatchUseCase } from './application/cv-import/create-import-batch.use-case';
import { GetImportBatchUseCase } from './application/cv-import/get-import-batch.use-case';
import { RemoveImportItemUseCase } from './application/cv-import/remove-import-item.use-case';
import { RequestImportUploadUseCase } from './application/cv-import/request-import-upload.use-case';
import { ConfirmImportUploadUseCase } from './application/cv-import/confirm-import-upload.use-case';
import { ListImportItemsUseCase } from './application/cv-import/list-import-items.use-case';
import { UpdateImportDraftUseCase } from './application/cv-import/update-import-draft.use-case';
import { ConfirmImportDraftUseCase } from './application/cv-import/confirm-import-draft.use-case';

/** Facade kept for CampaignsService: every method delegates to one use-case. */
@Injectable()
export class CvImportService {
  constructor(
    private readonly imports: CvImportRepository,
    private readonly createBatchUseCase: CreateImportBatchUseCase,
    private readonly getBatchUseCase: GetImportBatchUseCase,
    private readonly removeItemUseCase: RemoveImportItemUseCase,
    private readonly requestUploadUseCase: RequestImportUploadUseCase,
    private readonly confirmUploadUseCase: ConfirmImportUploadUseCase,
    private readonly listItemsUseCase: ListImportItemsUseCase,
    private readonly updateDraftUseCase: UpdateImportDraftUseCase,
    private readonly confirmDraftUseCase: ConfirmImportDraftUseCase,
  ) {}

  createBatch(userId: string, campaignId: string) {
    return this.createBatchUseCase.execute(userId, campaignId);
  }

  getBatch(userId: string, campaignId: string, batchId: string) {
    return this.getBatchUseCase.execute(userId, campaignId, batchId);
  }

  removeItem(userId: string, campaignId: string, itemId: string) {
    return this.removeItemUseCase.execute(userId, campaignId, itemId);
  }

  requestUploadUrl(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: RequestImportCvUploadDto,
  ) {
    return this.requestUploadUseCase.execute(userId, campaignId, batchId, dto);
  }

  confirmUpload(
    userId: string,
    campaignId: string,
    batchId: string,
    dto: ConfirmImportCvUploadDto,
  ) {
    return this.confirmUploadUseCase.execute(userId, campaignId, batchId, dto);
  }

  listItems(userId: string, campaignId: string) {
    return this.listItemsUseCase.execute(userId, campaignId);
  }

  updateDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    return this.updateDraftUseCase.execute(userId, campaignId, itemId, dto);
  }

  confirmDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    return this.confirmDraftUseCase.execute(userId, campaignId, itemId, dto);
  }

  hasPendingImports(campaignId: string): Promise<boolean> {
    return this.imports.hasPendingImports(campaignId);
  }
}
