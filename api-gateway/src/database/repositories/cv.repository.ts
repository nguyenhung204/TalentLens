import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface CvDocumentRow {
  id: string;
  user_id: string;
  organization_id?: string | null;
  minio_path: string;
  original_filename: string | null;
  file_size: number;
  upload_timestamp: Date;
  processing_status: string;
  structured_data: Record<string, unknown> | null;
  created_at: Date;
  candidate_id?: string | null;
}

export interface CvAnalysisRow {
  file_id: string;
  user_id: string;
  language: string;
  analysis_data: Record<string, unknown>;
}

/**
 * CvRepository — cv_documents, cv_analysis_results, cv_jd_match_results.
 */
@Injectable()
export class CvRepository extends BaseRepository {
  async createDocument(
    input: {
      id: string;
      userId: string;
      minioPath: string;
      fileSize: number;
      organizationId?: string | null;
      originalFilename?: string | null;
    },
    client?: PoolClient,
  ): Promise<CvDocumentRow> {
    const sql = `
      INSERT INTO cv_documents (id, user_id, organization_id, minio_path, original_filename, file_size, upload_timestamp, processing_status)
      VALUES ($1, $2, $3, $4, $5, $6, NOW(), 'pending')
      ON CONFLICT (id) DO NOTHING
      RETURNING *`;
    const values = [
      input.id,
      input.userId,
      input.organizationId ?? null,
      input.minioPath,
      input.originalFilename ?? null,
      input.fileSize,
    ];
    const result = client
      ? await this.queryWith<CvDocumentRow>(client, sql, values)
      : await this.query<CvDocumentRow>(sql, values);
    return result.rows[0];
  }

  /** Insert the metadata row for a confirmed upload (inside the caller's tx). */
  async insertUploadedDocument(
    client: PoolClient,
    input: {
      id: string;
      userId: string;
      minioPath: string;
      originalFilename: string | null;
      fileSize: number;
    },
  ): Promise<CvDocumentRow> {
    const result = await this.queryWith<CvDocumentRow>(
      client,
      `INSERT INTO cv_documents (id, user_id, minio_path, original_filename, file_size, upload_timestamp)
         VALUES ($1, $2, $3, $4, $5, NOW())
         RETURNING *`,
      [
        input.id,
        input.userId,
        input.minioPath,
        input.originalFilename,
        input.fileSize,
      ],
    );
    return result.rows[0];
  }

  /** Insert an HR-imported, organization/candidate-scoped document. */
  async insertOrgScopedDocument(input: {
    id: string;
    userId: string;
    organizationId: string;
    candidateId: string;
    minioPath: string;
    originalFilename: string | null;
    fileSize: number;
  }): Promise<CvDocumentRow> {
    const result = await this.query<CvDocumentRow>(
      `INSERT INTO cv_documents (
         id, user_id, organization_id, candidate_id, minio_path,
         original_filename, file_size, upload_timestamp
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       RETURNING *`,
      [
        input.id,
        input.userId,
        input.organizationId,
        input.candidateId,
        input.minioPath,
        input.originalFilename,
        input.fileSize,
      ],
    );
    return result.rows[0];
  }

  /** Insert a user-owned document on the shared pool (no outbox event). */
  async insertUserDocument(input: {
    id: string;
    userId: string;
    minioPath: string;
    fileSize: number;
  }): Promise<CvDocumentRow> {
    const result = await this.query<CvDocumentRow>(
      `INSERT INTO cv_documents (id, user_id, minio_path, file_size, upload_timestamp)
       VALUES ($1, $2, $3, $4, NOW())
       RETURNING *`,
      [input.id, input.userId, input.minioPath, input.fileSize],
    );
    return result.rows[0];
  }

  /** Document owned by the user or belonging to one of their organizations. */
  async findAccessibleDocument(
    fileId: string,
    userId: string,
  ): Promise<CvDocumentRow | null> {
    return this.queryOne<CvDocumentRow>(
      `SELECT cv.* FROM cv_documents cv
       WHERE cv.id = $1
         AND (
           cv.user_id = $2
           OR EXISTS (
             SELECT 1 FROM organization_members om
             WHERE om.org_id = cv.organization_id AND om.user_id = $2
           )
         )`,
      [fileId, userId],
    );
  }

  async listByUser(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<CvDocumentRow[]> {
    const result = await this.query<CvDocumentRow>(
      `SELECT * FROM cv_documents WHERE user_id = $1
       ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return result.rows;
  }

  /** structured_data from the cv_structured_data table (not cv_documents). */
  async findStructuredDataRow(
    fileId: string,
  ): Promise<{ structured_data: Record<string, string[]> } | null> {
    return this.queryOne<{ structured_data: Record<string, string[]> }>(
      'SELECT structured_data FROM cv_structured_data WHERE file_id = $1',
      [fileId],
    );
  }

  async hasAnalysisResult(fileId: string): Promise<boolean> {
    const row = await this.queryOne(
      'SELECT analysis_data FROM cv_analysis_results WHERE file_id = $1 LIMIT 1',
      [fileId],
    );
    return !!row;
  }

  /**
   * Campaign + JD text linked to a CV via campaign_candidates or
   * cv_import_items (first match).
   */
  async findCampaignJdContext(fileId: string): Promise<{
    campaign_id: string | null;
    campaign_title: string | null;
    jd_id: string | null;
    jd_text: string | null;
  } | null> {
    return this.queryOne(
      `SELECT c.id AS campaign_id, c.title AS campaign_title,
              c.job_description_id AS jd_id,
              jd.description_text AS jd_text
       FROM campaign_candidates cc
       JOIN campaigns c ON c.id = cc.campaign_id
       LEFT JOIN job_descriptions jd ON jd.id = c.job_description_id
       WHERE cc.cv_document_id = $1
       UNION ALL
       SELECT c.id, c.title, c.job_description_id, jd.description_text
       FROM cv_import_items i
       JOIN campaigns c ON c.id = i.campaign_id
       LEFT JOIN job_descriptions jd ON jd.id = c.job_description_id
       WHERE i.cv_document_id = $1
       LIMIT 1`,
      [fileId],
    );
  }

  async findByIdAndUser(
    fileId: string,
    userId: string,
  ): Promise<CvDocumentRow | null> {
    return this.queryOne<CvDocumentRow>(
      'SELECT * FROM cv_documents WHERE id = $1 AND user_id = $2',
      [fileId, userId],
    );
  }

  async findById(fileId: string): Promise<CvDocumentRow | null> {
    return this.queryOne<CvDocumentRow>(
      'SELECT * FROM cv_documents WHERE id = $1',
      [fileId],
    );
  }

  async exists(fileId: string, client?: PoolClient): Promise<boolean> {
    const sql = 'SELECT 1 AS present FROM cv_documents WHERE id = $1';
    const result = client
      ? await this.queryWith<{ present: number }>(client, sql, [fileId])
      : await this.query<{ present: number }>(sql, [fileId]);
    return result.rows.length > 0;
  }

  async getOwner(fileId: string): Promise<string | null> {
    const row = await this.queryOne<{ user_id: string }>(
      'SELECT user_id FROM cv_documents WHERE id = $1',
      [fileId],
    );
    return row?.user_id ?? null;
  }

  async getStructuredData(
    fileId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.queryOne<{
      structured_data: Record<string, unknown> | null;
    }>('SELECT structured_data FROM cv_documents WHERE id = $1', [fileId]);
    return row?.structured_data ?? null;
  }

  async updateProcessingStatus(
    fileId: string,
    status: string,
    structuredData?: Record<string, unknown> | null,
    client?: PoolClient,
  ): Promise<void> {
    const sql = structuredData
      ? 'UPDATE cv_documents SET processing_status = $2, structured_data = $3 WHERE id = $1'
      : 'UPDATE cv_documents SET processing_status = $2 WHERE id = $1';
    const values = structuredData
      ? [fileId, status, JSON.stringify(structuredData)]
      : [fileId, status];
    if (client) {
      await this.queryWith(client, sql, values);
    } else {
      await this.query(sql, values);
    }
  }

  async findAnalysis(
    fileId: string,
    userId: string,
    language: string,
  ): Promise<CvAnalysisRow | null> {
    return this.queryOne<CvAnalysisRow>(
      `SELECT analysis_data, language FROM cv_analysis_results
       WHERE file_id = $1 AND user_id = $2 AND language = $3`,
      [fileId, userId, language],
    );
  }

  async findJdMatchResult(
    fileId: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.queryOne<{
      match_result: Record<string, unknown>;
      language: string;
    }>(
      `SELECT match_result, language FROM cv_jd_match_results
       WHERE file_id = $1 AND user_id = $2
       ORDER BY created_at DESC LIMIT 1`,
      [fileId, userId],
    );
    if (!row) return null;
    return { ...(row.match_result ?? {}), language: row.language ?? 'en' };
  }

  /** Delete a cv_document if no references exist. Returns true if deleted. */
  async deleteIfOrphaned(
    fileId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const sql = `
      DELETE FROM cv_documents
      WHERE id = $1
        AND NOT EXISTS (SELECT 1 FROM campaign_candidates WHERE cv_document_id = $1)
        AND NOT EXISTS (SELECT 1 FROM interview_sessions WHERE cv_document_id = $1)
      RETURNING id`;
    const result = client
      ? await this.queryWith(client, sql, [fileId])
      : await this.query(sql, [fileId]);
    return result.rows.length > 0;
  }

  /** Register an uploaded CV as 'processing'; an existing id is left untouched. */
  async insertProcessingDocument(
    client: PoolClient,
    input: {
      id: string;
      userId: string;
      organizationId: string;
      minioPath: string;
      originalFilename: string;
      fileSize: number;
    },
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO cv_documents (
           id, user_id, organization_id, minio_path,
           original_filename, file_size, upload_timestamp, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6, NOW(), 'processing')
         ON CONFLICT (id) DO NOTHING`,
      [
        input.id,
        input.userId,
        input.organizationId,
        input.minioPath,
        input.originalFilename,
        input.fileSize,
      ],
    );
  }

  /** Register a candidate's uploaded CV as 'processing'; re-upload overwrites. */
  async upsertProcessingDocumentForCandidate(
    client: PoolClient,
    input: {
      id: string;
      userId: string;
      organizationId: string;
      candidateId: string;
      minioPath: string;
      originalFilename: string;
      fileSize: number;
    },
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO cv_documents (
           id, user_id, organization_id, candidate_id, minio_path,
           original_filename, file_size, upload_timestamp, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), 'processing')
         ON CONFLICT (id) DO UPDATE SET
           organization_id = EXCLUDED.organization_id,
           candidate_id = EXCLUDED.candidate_id,
           original_filename = EXCLUDED.original_filename,
           file_size = EXCLUDED.file_size,
           processing_status = 'processing'`,
      [
        input.id,
        input.userId,
        input.organizationId,
        input.candidateId,
        input.minioPath,
        input.originalFilename,
        input.fileSize,
      ],
    );
  }

  /** Record which candidate/organization owns a CV document. */
  async assignOwner(
    id: string,
    organizationId: string,
    candidateId: string,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `UPDATE cv_documents SET organization_id = $1, candidate_id = $2 WHERE id = $3`;
    const values = [organizationId, candidateId, id];
    if (client) {
      await this.queryWith(client, sql, values);
    } else {
      await this.query(sql, values);
    }
  }

  async isUsedByInterviewSession(
    client: PoolClient,
    fileId: string,
  ): Promise<boolean> {
    const row = await this.queryOneWith(
      client,
      'SELECT 1 FROM interview_sessions WHERE cv_document_id = $1 LIMIT 1',
      [fileId],
    );
    return !!row;
  }

  /**
   * Delete a CV document no campaign candidate references any more.
   * Returns its storage path, or null when it was still referenced.
   */
  async deleteIfUnlinked(
    client: PoolClient,
    fileId: string,
  ): Promise<{ minio_path: string | null } | null> {
    return this.queryOneWith<{ minio_path: string | null }>(
      client,
      `DELETE FROM cv_documents
         WHERE id = $1
           AND NOT EXISTS (
             SELECT 1 FROM campaign_candidates WHERE cv_document_id = $1
           )
         RETURNING minio_path`,
      [fileId],
    );
  }
}
