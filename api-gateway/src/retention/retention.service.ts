import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client as MinioClient } from 'minio';
import { Pool } from 'pg';
import { MINIO_CLIENT } from '../files/minio.provider';
import { PG_POOL } from '../interviews/pg.provider';

const BUCKET = 'interview-platform';

/**
 * Soft retention job: removes interview_media older than MEDIA_RETENTION_DAYS
 * from Postgres + MinIO. Runs on an interval (default 24h).
 */
@Injectable()
export class RetentionService implements OnModuleInit {
  private readonly logger = new Logger(RetentionService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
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
    setTimeout(() => {
      void this.purgeExpiredMedia();
      this.timer = setInterval(() => void this.purgeExpiredMedia(), intervalMs);
    }, 60_000);
  }

  async purgeExpiredMedia(): Promise<number> {
    const days = parseInt(
      this.config.get<string>('MEDIA_RETENTION_DAYS') ?? '90',
      10,
    );
    const result = await this.pool.query(
      `DELETE FROM interview_media
       WHERE created_at < NOW() - ($1 || ' days')::interval
       RETURNING minio_path`,
      [days],
    );
    let removed = 0;
    for (const row of result.rows) {
      const path = String(row.minio_path ?? '');
      if (!path.startsWith(`s3://${BUCKET}/`)) continue;
      const objectName = path.slice(`s3://${BUCKET}/`.length);
      try {
        await this.minio.removeObject(BUCKET, objectName);
        removed += 1;
      } catch (error) {
        this.logger.warn(
          `Failed to remove ${objectName}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    this.logger.log(
      `Retention purge: ${result.rowCount ?? 0} DB rows, ${removed} MinIO objects (>${days}d)`,
    );
    return removed;
  }
}
