import { adminJson } from './admin-request';

/** One rate_limit_config row (E17). */
export interface RateLimitItem {
  id: string;
  endpointPattern: string;
  httpMethod: string | null;
  maxRequests: number;
  windowSeconds: number;
  exempt: boolean;
  isCatchAll: boolean;
}

export interface RateLimitList {
  items: RateLimitItem[];
  reloadIntervalSeconds: number;
  builtInExempt: string[];
}

export interface RateLimitPatch {
  maxRequests?: number;
  windowSeconds?: number;
  exempt?: boolean;
}

export interface RetentionPolicy {
  enabled: boolean;
  defaultDays: number;
  batchSize: number;
  maxBatchesPerRun: number;
  intervalHours: number;
}

export interface RetentionRun {
  status: 'running' | 'succeeded' | 'failed';
  host: string | null;
  startedAt: string;
  finishedAt: string | null;
  summary: { scanned?: number; removed?: number; failed?: number; skipped?: number };
  error: string | null;
}

/** E19: policy from env, latest purge run, capped expired backlog. */
export interface RetentionStatus {
  policy: RetentionPolicy;
  lastRun: RetentionRun | null;
  nextRunEstimate: string | null;
  expiredBacklog: number;
  expiredBacklogCapped: boolean;
}

export function listRateLimits(): Promise<RateLimitList> {
  return adminJson('/admin/rate-limits', undefined, 'Không tải được giới hạn truy cập');
}

export function updateRateLimit(id: string, patch: RateLimitPatch): Promise<RateLimitItem> {
  return adminJson(
    `/admin/rate-limits/${encodeURIComponent(id)}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) },
    'Không lưu được giới hạn',
  );
}

export function getRetentionStatus(): Promise<RetentionStatus> {
  return adminJson('/admin/retention', undefined, 'Không tải được trạng thái lưu trữ');
}
