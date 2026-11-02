import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client as MinioClient } from 'minio';
import {
  RetentionRepository,
  type ExpiredMediaCursor,
  type ExpiredMediaRow,
} from '../database';
import { MINIO_CLIENT } from '../files/minio.provider';
import { runDetached } from '../common/async-utils';

const BUCKET = 'interview-platform';
const RETENTION_LOCK_NAME = 'retention:interview_media_purge';
const RETENTION_DEFAULT_BATCH_SIZE = 100;
const RETENTION_MAX_BATCH_SIZE = 500;
/** Upper bound per run (x batch size rows); the daily run resumes the rest. */
const RETENTION_MAX_BATCHES_PER_RUN = 100;
const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETENTION_FIRST_RUN_DELAY_MS = 60_000;

type MediaCursor = ExpiredMediaCursor;

type PurgeOutcome = 'removed' | 'failed' | 'skipped';

/**
 * Retention job for interview media (first run 60s after boot, then daily).
 * Object deletion is deliberately performed before deleting its database row:
 * a transient MinIO error leaves the row eligible for the next run instead of
 * creating an untraceable orphan object.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RetentionService.name);
  private timer?: NodeJS.Timeout;
  private startTimer?: NodeJS.Timeout;

  constructor(
    private readonly retention: RetentionRepository,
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
    const run = () =>
      runDetached(this.logger, 'Media retention purge', () =>
        this.purgeExpiredMedia(),
      );
    this.startTimer = setTimeout(() => {
      this.startTimer = undefined;
      run();
      this.timer = setInterval(run, RETENTION_INTERVAL_MS);
    }, RETENTION_FIRST_RUN_DELAY_MS);
  }

  onModuleDestroy(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.timer) clearInterval(this.timer);
    this.startTimer = undefined;
    this.timer = undefined;
  }

  /**
   * Purges every media row past its retention window, batch by batch.
   *
   * - Only one replica runs it: a session-level Postgres advisory lock is held
   *   on a dedicated connection for the whole run; other replicas skip.
   * - Keyset pagination on (created_at, id) moves past rows that are skipped
   *   or fail, so a bad row can no longer pin the head of the queue; failed
   *   rows stay in place and are retried by the next run.
   * - A run stops after RETENTION_MAX_BATCHES_PER_RUN batches so one huge
   *   backlog cannot monopolise MinIO/Postgres; the next run continues.
   */
  async purgeExpiredMedia(): Promise<number> {
    const outcome = await this.retention.withAdvisoryLock(
      RETENTION_LOCK_NAME,
      () => this.purgeAllBatches(),
      (error: unknown) =>
        this.logger.warn(
          `Failed to release retention lock: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
    if (!outcome.acquired) {
      this.logger.log('Retention purge already running on another replica');
      return 0;
    }
    return outcome.result;
  }

  private async purgeAllBatches(): Promise<number> {
    const defaultDays = parseInt(
      this.config.get<string>('MEDIA_RETENTION_DAYS') ?? '90',
      10,
    );
    const batchSize = Math.max(
      1,
      Math.min(
        RETENTION_MAX_BATCH_SIZE,
        Number(this.config.get<string>('RETENTION_BATCH_SIZE')) ||
          RETENTION_DEFAULT_BATCH_SIZE,
      ),
    );

    let cursor: MediaCursor | null = null;
    let scanned = 0;
    let removed = 0;
    let failed = 0;
    let skipped = 0;
    for (let batch = 0; batch < RETENTION_MAX_BATCHES_PER_RUN; batch += 1) {
      const rows = await this.findExpiredBatch(defaultDays, batchSize, cursor);
      scanned += rows.length;
      for (const row of rows) {
        const outcome = await this.purgeRow(row);
        if (outcome === 'removed') removed += 1;
        else if (outcome === 'failed') failed += 1;
        else skipped += 1;
      }
      if (rows.length < batchSize) break;
      const last = rows[rows.length - 1];
      cursor = { createdAt: last.created_at, id: last.id };
    }
    this.logger.log(
      `Retention purge: ${removed}/${scanned} media records removed (${failed} failed, ${skipped} skipped)`,
    );
    return removed;
  }

  private findExpiredBatch(
    defaultDays: number,
    batchSize: number,
    cursor: MediaCursor | null,
  ): Promise<ExpiredMediaRow[]> {
    return this.retention.findExpiredMediaBatch(defaultDays, batchSize, cursor);
  }

  /** Object first, then row: a MinIO failure leaves the row for the next run. */
  private async purgeRow(row: ExpiredMediaRow): Promise<PurgeOutcome> {
    const path = String(row.minio_path ?? '');
    if (!path.startsWith(`s3://${BUCKET}/`)) {
      this.logger.warn(`Skipping media ${row.id}: unsupported object path`);
      return 'skipped';
    }
    const objectName = path.slice(`s3://${BUCKET}/`.length);
    try {
      await this.minio.removeObject(BUCKET, objectName);
      const deleted = await this.retention.deleteMediaRecord(row.id, path);
      return deleted ? 'removed' : 'skipped';
    } catch (error) {
      this.logger.warn(
        `Failed to purge media ${row.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 'failed';
    }
  }
}
