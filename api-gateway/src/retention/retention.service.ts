import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client as MinioClient } from 'minio';
import { DatabaseService } from '../database';
import { MINIO_CLIENT } from '../files/minio.provider';
import { runDetached } from '../common/async-utils';

const BUCKET = 'interview-platform';

/**
 * Retention job for interview media. Object deletion is deliberately performed
 * before deleting its database row: a transient MinIO error leaves the row
 * eligible for the next run instead of creating an untraceable orphan object.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RetentionService.name);
  private timer?: NodeJS.Timeout;
  private startTimer?: NodeJS.Timeout;

  constructor(
    private readonly db: DatabaseService,
    @Inject(MINIO_CLIENT) private readonly minio: MinioClient,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    const enabled =
      (this.config.get<string>('RETENTION_JOB_ENABLED') ?? 'true') === 'true';
    if (!enabled) {
      this.logger.log('Retention job disabled');
      return;
    }
    const intervalMs = 24 * 60 * 60 * 1000;
    // Delay first run 60s after boot
    const run = () =>
      runDetached(this.logger, 'Media retention purge', () =>
        this.purgeExpiredMedia(),
      );
    this.startTimer = setTimeout(() => {
      this.startTimer = undefined;
      run();
      this.timer = setInterval(run, intervalMs);
    }, 60_000);
  }

  onModuleDestroy(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.timer) clearInterval(this.timer);
    this.startTimer = undefined;
    this.timer = undefined;
  }

  async purgeExpiredMedia(): Promise<number> {
    const defaultDays = parseInt(
      this.config.get<string>('MEDIA_RETENTION_DAYS') ?? '90',
      10,
    );
    const batchSize = Math.max(
      1,
      Math.min(
        500,
        Number(this.config.get<string>('RETENTION_BATCH_SIZE')) || 100,
      ),
    );
    const result = await this.db.query<{ id: string; minio_path: string }>(
      `SELECT media.id, media.minio_path
       FROM interview_media AS media
       LEFT JOIN LATERAL (
         SELECT MIN(retention_days) AS retention_days
         FROM consents
         WHERE session_id = media.session_id
       ) AS consent ON TRUE
       WHERE media.created_at < NOW() - (
         GREATEST(1, COALESCE(consent.retention_days, $1)) || ' days'
       )::interval
       ORDER BY media.created_at ASC
       LIMIT $2`,
      [defaultDays, batchSize],
    );

    let removed = 0;
    for (const row of result.rows) {
      const path = String(row.minio_path ?? '');
      if (!path.startsWith(`s3://${BUCKET}/`)) {
        this.logger.warn(`Skipping media ${row.id}: unsupported object path`);
        continue;
      }
      const objectName = path.slice(`s3://${BUCKET}/`.length);
      try {
        await this.minio.removeObject(BUCKET, objectName);
        const deletion = await this.db.query(
          'DELETE FROM interview_media WHERE id = $1 AND minio_path = $2',
          [row.id, path],
        );
        removed += deletion.rowCount ?? 0;
      } catch (error) {
        this.logger.warn(
          `Failed to remove ${objectName}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    this.logger.log(
      `Retention purge: ${removed}/${result.rowCount ?? 0} media records removed`,
    );
    return removed;
  }
}
