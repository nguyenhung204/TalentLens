import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { hostname } from 'node:os';
import { Client as MinioClient } from 'minio';
import {
  RetentionRepository,
  type ExpiredMediaCursor,
  type ExpiredMediaRow,
} from '../database';
import { MINIO_CLIENT } from '../files/minio.provider';
import { runDetached } from '../common/async-utils';
import {
  MEDIA_PURGE_JOB,
  readRetentionPolicy,
  type RetentionPolicy,
} from './retention-policy';

const BUCKET = 'interview-platform';
const RETENTION_LOCK_NAME = 'retention:interview_media_purge';
const ERROR_MAX_LENGTH = 500;
const RETENTION_FIRST_RUN_DELAY_MS = 60_000;

type MediaCursor = ExpiredMediaCursor;

type PurgeOutcome = 'removed' | 'failed' | 'skipped';

interface PurgeSummary {
  scanned: number;
  removed: number;
  failed: number;
  skipped: number;
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    ERROR_MAX_LENGTH,
  );
}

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

  private policy(): RetentionPolicy {
    return readRetentionPolicy((key) => this.config.get<string>(key));
  }

  onModuleInit() {
    const policy = this.policy();
    if (!policy.enabled) {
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
      this.timer = setInterval(run, policy.intervalHours * 60 * 60 * 1000);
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
   * - The replica that runs it records start/end in maintenance_job_runs
   *   (admin console). Recording is best effort: it never fails the purge.
   */
  async purgeExpiredMedia(): Promise<number> {
    const outcome = await this.retention.withAdvisoryLock(
      RETENTION_LOCK_NAME,
      () => this.recordedRun(),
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

  private async recordedRun(): Promise<number> {
    await this.safeRecord('start', () =>
      this.retention.recordRunStart(MEDIA_PURGE_JOB, hostname()),
    );
    let summary: PurgeSummary;
    try {
      summary = await this.purgeAllBatches();
    } catch (error) {
      await this.safeRecord('failure', () =>
        this.retention.recordRunFinish(MEDIA_PURGE_JOB, {
          status: 'failed',
          error: errorText(error),
        }),
      );
      throw error;
    }
    await this.safeRecord('finish', () =>
      this.retention.recordRunFinish(MEDIA_PURGE_JOB, {
        status: 'succeeded',
        summary: { ...summary },
      }),
    );
    return summary.removed;
  }

  private async safeRecord(
    step: string,
    write: () => Promise<void>,
  ): Promise<void> {
    try {
      await write();
    } catch (error) {
      this.logger.warn(
        `Failed to record retention run ${step}: ${errorText(error)}`,
      );
    }
  }

  private async purgeAllBatches(): Promise<PurgeSummary> {
    const { defaultDays, batchSize, maxBatchesPerRun } = this.policy();

    let cursor: MediaCursor | null = null;
    const summary: PurgeSummary = {
      scanned: 0,
      removed: 0,
      failed: 0,
      skipped: 0,
    };
    for (let batch = 0; batch < maxBatchesPerRun; batch += 1) {
      const rows = await this.findExpiredBatch(defaultDays, batchSize, cursor);
      summary.scanned += rows.length;
      for (const row of rows) {
        summary[await this.purgeRow(row)] += 1;
      }
      if (rows.length < batchSize) break;
      const last = rows[rows.length - 1];
      cursor = { createdAt: last.created_at, id: last.id };
    }
    this.logger.log(
      `Retention purge: ${summary.removed}/${summary.scanned} media records removed (${summary.failed} failed, ${summary.skipped} skipped)`,
    );
    return summary;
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
