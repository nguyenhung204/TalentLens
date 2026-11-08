import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RetentionRepository, type MaintenanceJobRunRow } from '../../database';
import {
  MEDIA_PURGE_JOB,
  readRetentionPolicy,
  type RetentionPolicy,
} from '../../retention/retention-policy';

/** Expired rows are counted up to this many (a huge backlog stays cheap). */
export const EXPIRED_BACKLOG_CAP = 10_000;

export interface RetentionRunView {
  status: MaintenanceJobRunRow['status'];
  host: string | null;
  startedAt: string;
  finishedAt: string | null;
  summary: Record<string, unknown>;
  error: string | null;
}

export interface RetentionStatus {
  policy: RetentionPolicy;
  lastRun: RetentionRunView | null;
  nextRunEstimate: string | null;
  expiredBacklog: number;
  expiredBacklogCapped: boolean;
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

/**
 * `GET /admin/retention` (E19): policy from env (same reader as the job),
 * latest recorded run, a next-run estimate (finished + interval; the real
 * timer is per process) and the capped expired backlog.
 */
@Injectable()
export class GetRetentionStatusUseCase {
  constructor(
    private readonly retention: RetentionRepository,
    private readonly config: ConfigService,
  ) {}

  async execute(): Promise<RetentionStatus> {
    const policy = readRetentionPolicy((key) => this.config.get<string>(key));
    const [run, expired] = await Promise.all([
      this.retention.findLastRun(MEDIA_PURGE_JOB),
      this.retention.countExpiredCapped(
        policy.defaultDays,
        EXPIRED_BACKLOG_CAP,
      ),
    ]);
    const lastRun: RetentionRunView | null = run
      ? {
          status: run.status,
          host: run.host,
          startedAt: iso(run.started_at)!,
          finishedAt: iso(run.finished_at),
          summary: run.summary ?? {},
          error: run.error,
        }
      : null;
    const nextRunEstimate =
      policy.enabled && run?.finished_at
        ? new Date(
            new Date(run.finished_at).getTime() +
              policy.intervalHours * 3_600_000,
          ).toISOString()
        : null;
    return {
      policy,
      lastRun,
      nextRunEstimate,
      expiredBacklog: Math.min(expired, EXPIRED_BACKLOG_CAP),
      expiredBacklogCapped: expired > EXPIRED_BACKLOG_CAP,
    };
  }
}
