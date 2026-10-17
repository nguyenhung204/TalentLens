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
import { DatabaseService, CampaignRepository, CvRepository } from '../database';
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
    private readonly db: DatabaseService,
    private readonly campaignRepo: CampaignRepository,
    private readonly cvRepo: CvRepository,
    private readonly files: FileService,
    private readonly outbox: OutboxService,
  ) {}

  private async assertCampaignAccess(userId: string, campaignId: string) {
    return this.campaignRepo.findScopedOrFail(userId, campaignId);
  }

  async createBatch(userId: string, campaignId: string) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    if (campaign.status !== 'draft' && campaign.status !== 'published') {
      throw new BadRequestException(
        'CV import is only allowed for draft or published campaigns',
      );
    }
    const result = await this.db.query(
      `INSERT INTO cv_import_batches (campaign_id, organization_id, created_by)
       SELECT $1, $2, $3
       WHERE EXISTS (
         SELECT 1 FROM campaigns
         WHERE id = $1
           AND (expires_at IS NULL OR expires_at > clock_timestamp())
       )
       RETURNING *`,
      [campaignId, campaign.organization_id, userId],
    );
    if (!result.rows[0]) throw new GoneException('Campaign has expired');
    return result.rows[0];
  }

  async getBatch(userId: string, campaignId: string, batchId: string) {
    await this.assertCampaignAccess(userId, campaignId);
    const batch = await this.db.query(
      `SELECT * FROM cv_import_batches WHERE id = $1 AND campaign_id = $2`,
      [batchId, campaignId],
    );
    if (!batch.rows[0]) throw new NotFoundException('Import batch not found');

    const items = await this.db.query(
      `SELECT * FROM cv_import_items WHERE batch_id = $1 ORDER BY created_at ASC`,
      [batchId],
    );
    return { ...batch.rows[0], items: items.rows };
  }

  async removeItem(userId: string, campaignId: string, itemId: string) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    const item = await this.db.query(
      `SELECT i.*, cv.minio_path
       FROM cv_import_items i
       LEFT JOIN cv_documents cv ON cv.id = i.cv_document_id
       WHERE i.id = $1 AND i.campaign_id = $2`,
      [itemId, campaignId],
    );
    const row = item.rows[0];
    if (!row) throw new NotFoundException('Import item not found');
    if (row.status === 'confirmed') {
      throw new BadRequestException(
        'Confirmed CVs must be removed from the candidate list',
      );
    }

    const client = await this.db.getClient();
    let deleteObject = true;
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM cv_import_items WHERE id = $1', [itemId]);
      if (row.cv_document_id) {
        deleteObject = await this.cvRepo.deleteIfOrphaned(
          row.cv_document_id,
          client,
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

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
    const batch = await this.db.query(
      `SELECT id FROM cv_import_batches
       WHERE id = $1 AND campaign_id = $2 AND status = 'open'`,
      [batchId, campaignId],
    );
    if (!batch.rows[0]) {
      throw new NotFoundException('Open import batch not found');
    }
    if (dto.file_size > MAX_CV_UPLOAD_BYTES) {
      throw new BadRequestException('File exceeds 10MB limit');
    }

    const presigned = await this.files.generateImportBatchUploadUrl(
      campaign.organization_id,
      batchId,
    );

    const item = await this.db.query(
      `INSERT INTO cv_import_items
       (batch_id, campaign_id, file_id, original_filename, status)
       SELECT $1, $2, $3, $4, 'pending_upload'
       WHERE EXISTS (
         SELECT 1 FROM campaigns
         WHERE id = $2
           AND (expires_at IS NULL OR expires_at > clock_timestamp())
       )
       RETURNING *`,
      [batchId, campaignId, presigned.file_id, dto.filename],
    );
    if (!item.rows[0]) throw new GoneException('Campaign has expired');

    return {
      ...presigned,
      import_item_id: item.rows[0].id,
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
    const item = await this.db.query(
      `SELECT * FROM cv_import_items
       WHERE id = $1 AND batch_id = $2 AND campaign_id = $3`,
      [dto.import_item_id, batchId, campaignId],
    );
    if (!item.rows[0]) {
      throw new NotFoundException('Import item not found');
    }
    if (item.rows[0].file_id !== dto.file_id) {
      throw new BadRequestException('file_id does not match import item');
    }

    const minioPath = this.files.buildImportBatchMinioPath(
      campaign.organization_id,
      batchId,
      dto.file_id,
    );
    const { size } = await this.files.verifyUpload(minioPath);

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO cv_documents (
           id, user_id, organization_id, minio_path,
           original_filename, file_size, upload_timestamp, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6, NOW(), 'processing')
         ON CONFLICT (id) DO NOTHING`,
        [
          dto.file_id,
          userId,
          campaign.organization_id,
          minioPath,
          dto.original_filename,
          size,
        ],
      );

      await client.query(
        `UPDATE cv_import_items
         SET status = 'extracting', cv_document_id = $2, updated_at = NOW()
         WHERE id = $1`,
        [dto.import_item_id, dto.file_id],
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

      await client.query('COMMIT');
      this.logger.log(
        `Import CV confirmed item=${dto.import_item_id} file=${dto.file_id}`,
      );
      return { import_item_id: dto.import_item_id, file_id: dto.file_id };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listItems(userId: string, campaignId: string) {
    await this.assertCampaignAccess(userId, campaignId);
    const result = await this.db.query(
      `SELECT * FROM cv_import_items
       WHERE campaign_id = $1
       ORDER BY created_at DESC`,
      [campaignId],
    );
    return result.rows;
  }

  async updateDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    await this.assertCampaignAccess(userId, campaignId);
    const result = await this.db.query(
      `UPDATE cv_import_items
       SET extracted_email = lower($1),
           extracted_full_name = $2,
           extracted_phone = $3,
           updated_at = NOW()
       WHERE id = $4 AND campaign_id = $5
         AND status IN ('needs_review', 'ready', 'duplicate')
       RETURNING *`,
      [dto.email, dto.full_name, dto.phone ?? null, itemId, campaignId],
    );
    if (!result.rows[0]) {
      throw new NotFoundException('Import item not found or not editable');
    }
    return result.rows[0];
  }

  async confirmDraft(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    const campaign = await this.assertCampaignAccess(userId, campaignId);
    assertCampaignNotExpired(campaign.expires_at);
    const itemRes = await this.db.query(
      `SELECT * FROM cv_import_items
       WHERE id = $1 AND campaign_id = $2`,
      [itemId, campaignId],
    );
    const item = itemRes.rows[0];
    if (!item) throw new NotFoundException('Import item not found');
    if (!['needs_review', 'ready', 'duplicate'].includes(item.status)) {
      throw new BadRequestException('Import item cannot be confirmed yet');
    }

    const email = dto.email.trim().toLowerCase();
    const fullName = dto.full_name.trim();
    const phone = dto.phone?.trim() ?? null;

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');

      const duplicate = await client.query(
        `SELECT cc.id FROM campaign_candidates cc
         JOIN candidates c ON c.id = cc.candidate_id
         WHERE cc.campaign_id = $1 AND lower(c.email) = lower($2)
           AND ($3::uuid IS NULL OR cc.candidate_id <> $3)`,
        [campaignId, email, item.candidate_id],
      );
      if (duplicate.rows[0]) {
        await client.query(
          `UPDATE cv_import_items SET status = 'duplicate', updated_at = NOW()
           WHERE id = $1`,
          [itemId],
        );
        await client.query('ROLLBACK');
        throw new BadRequestException(
          'A candidate with this email is already in the campaign',
        );
      }

      const candidate = await client.query(
        `INSERT INTO candidates (organization_id, email, full_name, phone)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (organization_id, email) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             phone = COALESCE(EXCLUDED.phone, candidates.phone)
         RETURNING *`,
        [campaign.organization_id, email, fullName, phone],
      );

      const attached = await client.query(
        `INSERT INTO campaign_candidates (campaign_id, candidate_id, cv_document_id, status)
         SELECT $1, $2, $3, 'PENDING'
         WHERE EXISTS (
           SELECT 1 FROM campaigns
           WHERE id = $1
             AND (expires_at IS NULL OR expires_at > clock_timestamp())
         )
         ON CONFLICT (campaign_id, candidate_id) DO UPDATE
         SET cv_document_id = COALESCE(EXCLUDED.cv_document_id, campaign_candidates.cv_document_id),
             status = 'PENDING'
         RETURNING campaign_id`,
        [campaignId, candidate.rows[0].id, item.cv_document_id],
      );
      if (!attached.rows[0]) {
        throw new GoneException('Campaign has expired');
      }

      if (item.cv_document_id) {
        await client.query(
          `UPDATE cv_documents
           SET candidate_id = $1, organization_id = $2
           WHERE id = $3`,
          [candidate.rows[0].id, campaign.organization_id, item.cv_document_id],
        );
      }

      const updated = await client.query(
        `UPDATE cv_import_items
         SET status = 'confirmed',
             candidate_id = $1,
             extracted_email = $2,
             extracted_full_name = $3,
             extracted_phone = $4,
             updated_at = NOW()
         WHERE id = $5
         RETURNING *`,
        [candidate.rows[0].id, email, fullName, phone, itemId],
      );

      await client.query('COMMIT');
      return updated.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async hasPendingImports(campaignId: string): Promise<boolean> {
    const result = await this.db.query(
      `SELECT 1 FROM cv_import_items
       WHERE campaign_id = $1
         AND status IN ('pending_upload', 'uploaded', 'extracting', 'needs_review', 'duplicate')
       LIMIT 1`,
      [campaignId],
    );
    return !!result.rows[0];
  }

  /** Called from CvService when cv.processed event arrives. */
  async handleProcessedCv(
    fileId: string,
    structuredData: Record<string, unknown>,
  ): Promise<void> {
    const itemRes = await this.db.query(
      `SELECT * FROM cv_import_items WHERE cv_document_id = $1`,
      [fileId],
    );
    const item = itemRes.rows[0];
    if (!item) return;

    const extracted = this.extractContact(structuredData);
    const skills = this.extractSkills(structuredData);

    let status: string;
    if (extracted.email && extracted.fullName) {
      status = 'ready';
    } else {
      status = 'needs_review';
    }

    const dup = extracted.email
      ? await this.db.query(
          `SELECT 1 FROM candidates c
           JOIN campaign_candidates cc ON cc.candidate_id = c.id
           WHERE cc.campaign_id = $1 AND lower(c.email) = lower($2)`,
          [item.campaign_id, extracted.email],
        )
      : { rows: [] };
    if (dup.rows[0]) {
      status = 'duplicate';
    }

    await this.db.query(
      `UPDATE cv_import_items SET
         status = $1,
         extracted_email = $2,
         extracted_full_name = $3,
         extracted_phone = $4,
         extracted_skills = $5,
         structured_preview = $6,
         updated_at = NOW()
       WHERE id = $7`,
      [
        status,
        extracted.email,
        extracted.fullName,
        extracted.phone,
        skills,
        JSON.stringify(structuredData),
        item.id,
      ],
    );
  }

  private extractContact(data: Record<string, unknown>) {
    let email = '';
    let phone = '';
    let fullName = String(data.full_name ?? data.name ?? '').trim();

    const contact = data.contact_info;
    const lines: string[] = [];
    if (Array.isArray(contact)) {
      lines.push(...contact.map(String));
    } else if (typeof contact === 'string') {
      lines.push(contact);
    } else if (contact && typeof contact === 'object') {
      const obj = contact as Record<string, unknown>;
      if (typeof obj.email === 'string') email = obj.email;
      if (typeof obj.phone === 'string') phone = obj.phone;
      if (typeof obj.full_name === 'string') fullName = obj.full_name;
    }

    for (const line of lines) {
      const emailMatch = line.match(/[\w.+-]+@[\w.-]+\.\w+/);
      if (!email && emailMatch) email = emailMatch[0].toLowerCase();
      if (!phone && /(\+?\d[\d\s().-]{7,}\d)/.test(line)) {
        phone = line.trim();
      }
      if (!fullName && line.length > 2 && !emailMatch) {
        fullName = line.trim();
      }
    }

    return { email, phone, fullName };
  }

  private extractSkills(data: Record<string, unknown>): string[] {
    const skills = data.skills;
    if (Array.isArray(skills)) {
      return skills.map((s) => String(s)).slice(0, 20);
    }
    return [];
  }
}
