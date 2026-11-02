import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface CvImportBatchRow {
  id: string;
  campaign_id: string;
  organization_id: string;
  created_by: string;
  status: string;
  created_at: Date;
  [key: string]: unknown;
}

export interface CvImportItemRow {
  id: string;
  batch_id: string;
  campaign_id: string;
  file_id: string | null;
  cv_document_id: string | null;
  candidate_id: string | null;
  original_filename: string | null;
  status: string;
  created_at: Date;
  [key: string]: unknown;
}

export interface CvImportItemWithPathRow extends CvImportItemRow {
  minio_path: string | null;
}

export interface ConfirmImportItemInput {
  itemId: string;
  candidateId: string;
  email: string;
  fullName: string;
  phone: string | null;
}

/**
 * Persistence boundary for cv_import_batches and cv_import_items.
 *
 * "IfCampaignActive" methods guard on the campaign not being expired at the
 * database write boundary (clock_timestamp()) and return null when it is.
 */
@Injectable()
export class CvImportRepository extends BaseRepository {
  async createBatchIfCampaignActive(input: {
    campaignId: string;
    organizationId: string;
    createdBy: string;
  }): Promise<CvImportBatchRow | null> {
    return this.queryOne<CvImportBatchRow>(
      `INSERT INTO cv_import_batches (campaign_id, organization_id, created_by)
       SELECT $1, $2, $3
       WHERE EXISTS (
         SELECT 1 FROM campaigns
         WHERE id = $1
           AND (expires_at IS NULL OR expires_at > clock_timestamp())
       )
       RETURNING *`,
      [input.campaignId, input.organizationId, input.createdBy],
    );
  }

  async findBatch(
    batchId: string,
    campaignId: string,
  ): Promise<CvImportBatchRow | null> {
    return this.queryOne<CvImportBatchRow>(
      `SELECT * FROM cv_import_batches WHERE id = $1 AND campaign_id = $2`,
      [batchId, campaignId],
    );
  }

  async listItemsByBatch(batchId: string): Promise<CvImportItemRow[]> {
    const result = await this.query<CvImportItemRow>(
      `SELECT * FROM cv_import_items WHERE batch_id = $1 ORDER BY created_at ASC`,
      [batchId],
    );
    return result.rows;
  }

  async listItemsByCampaign(campaignId: string): Promise<CvImportItemRow[]> {
    const result = await this.query<CvImportItemRow>(
      `SELECT * FROM cv_import_items
       WHERE campaign_id = $1
       ORDER BY created_at DESC`,
      [campaignId],
    );
    return result.rows;
  }

  /** Item joined with its CV document's storage path (if any). */
  async findItemWithDocumentPath(
    itemId: string,
    campaignId: string,
  ): Promise<CvImportItemWithPathRow | null> {
    return this.queryOne<CvImportItemWithPathRow>(
      `SELECT i.*, cv.minio_path
       FROM cv_import_items i
       LEFT JOIN cv_documents cv ON cv.id = i.cv_document_id
       WHERE i.id = $1 AND i.campaign_id = $2`,
      [itemId, campaignId],
    );
  }

  async findItem(
    itemId: string,
    campaignId: string,
  ): Promise<CvImportItemRow | null> {
    return this.queryOne<CvImportItemRow>(
      `SELECT * FROM cv_import_items
       WHERE id = $1 AND campaign_id = $2`,
      [itemId, campaignId],
    );
  }

  async findItemInBatch(
    itemId: string,
    batchId: string,
    campaignId: string,
  ): Promise<CvImportItemRow | null> {
    return this.queryOne<CvImportItemRow>(
      `SELECT * FROM cv_import_items
       WHERE id = $1 AND batch_id = $2 AND campaign_id = $3`,
      [itemId, batchId, campaignId],
    );
  }

  async isBatchOpen(batchId: string, campaignId: string): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT id FROM cv_import_batches
       WHERE id = $1 AND campaign_id = $2 AND status = 'open'`,
      [batchId, campaignId],
    );
    return !!row;
  }

  async createPendingUploadItemIfCampaignActive(input: {
    batchId: string;
    campaignId: string;
    fileId: string;
    originalFilename: string;
  }): Promise<CvImportItemRow | null> {
    return this.queryOne<CvImportItemRow>(
      `INSERT INTO cv_import_items
       (batch_id, campaign_id, file_id, original_filename, status)
       SELECT $1, $2, $3, $4, 'pending_upload'
       WHERE EXISTS (
         SELECT 1 FROM campaigns
         WHERE id = $2
           AND (expires_at IS NULL OR expires_at > clock_timestamp())
       )
       RETURNING *`,
      [input.batchId, input.campaignId, input.fileId, input.originalFilename],
    );
  }

  async deleteItem(client: PoolClient, itemId: string): Promise<void> {
    await this.queryWith(client, 'DELETE FROM cv_import_items WHERE id = $1', [
      itemId,
    ]);
  }

  async markItemExtracting(
    client: PoolClient,
    itemId: string,
    cvDocumentId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE cv_import_items
         SET status = 'extracting', cv_document_id = $2, updated_at = NOW()
         WHERE id = $1`,
      [itemId, cvDocumentId],
    );
  }

  /** Only items still awaiting review are editable. */
  async updateDraftFields(input: {
    itemId: string;
    campaignId: string;
    email: string;
    fullName: string;
    phone: string | null;
  }): Promise<CvImportItemRow | null> {
    return this.queryOne<CvImportItemRow>(
      `UPDATE cv_import_items
       SET extracted_email = lower($1),
           extracted_full_name = $2,
           extracted_phone = $3,
           updated_at = NOW()
       WHERE id = $4 AND campaign_id = $5
         AND status IN ('needs_review', 'ready', 'duplicate')
       RETURNING *`,
      [
        input.email,
        input.fullName,
        input.phone,
        input.itemId,
        input.campaignId,
      ],
    );
  }

  async markItemDuplicate(client: PoolClient, itemId: string): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE cv_import_items SET status = 'duplicate', updated_at = NOW()
           WHERE id = $1`,
      [itemId],
    );
  }

  async markItemConfirmed(
    client: PoolClient,
    input: ConfirmImportItemInput,
  ): Promise<CvImportItemRow> {
    const result = await this.queryWith<CvImportItemRow>(
      client,
      `UPDATE cv_import_items
         SET status = 'confirmed',
             candidate_id = $1,
             extracted_email = $2,
             extracted_full_name = $3,
             extracted_phone = $4,
             updated_at = NOW()
         WHERE id = $5
         RETURNING *`,
      [
        input.candidateId,
        input.email,
        input.fullName,
        input.phone,
        input.itemId,
      ],
    );
    return result.rows[0];
  }

  async hasPendingImports(campaignId: string): Promise<boolean> {
    const row = await this.queryOne(
      `SELECT 1 FROM cv_import_items
       WHERE campaign_id = $1
         AND status IN ('pending_upload', 'uploaded', 'extracting', 'needs_review', 'duplicate')
       LIMIT 1`,
      [campaignId],
    );
    return !!row;
  }
}
