/**
 * Media retention policy, read from env. Pure: shared by the purge job and
 * the admin console status endpoint (job 005 E19) so both always agree.
 */

export const MEDIA_PURGE_JOB = 'media_purge';
export const RETENTION_DEFAULT_DAYS = 90;
export const RETENTION_DEFAULT_BATCH_SIZE = 100;
export const RETENTION_MAX_BATCH_SIZE = 500;
/** Upper bound per run (x batch size rows); the daily run resumes the rest. */
export const RETENTION_MAX_BATCHES_PER_RUN = 100;
export const RETENTION_INTERVAL_HOURS = 24;

export interface RetentionPolicy {
  enabled: boolean;
  defaultDays: number;
  batchSize: number;
  maxBatchesPerRun: number;
  intervalHours: number;
}

/** Env lookup, e.g. `(key) => config.get<string>(key)`. */
export type EnvLookup = (key: string) => string | undefined;

export function readRetentionPolicy(env: EnvLookup): RetentionPolicy {
  const days = parseInt(env('MEDIA_RETENTION_DAYS') ?? '', 10);
  const batch = Number(env('RETENTION_BATCH_SIZE'));
  return {
    enabled: (env('RETENTION_JOB_ENABLED') ?? 'true') === 'true',
    defaultDays: Number.isFinite(days) ? days : RETENTION_DEFAULT_DAYS,
    batchSize: Math.max(
      1,
      Math.min(RETENTION_MAX_BATCH_SIZE, batch || RETENTION_DEFAULT_BATCH_SIZE),
    ),
    maxBatchesPerRun: RETENTION_MAX_BATCHES_PER_RUN,
    intervalHours: RETENTION_INTERVAL_HOURS,
  };
}
