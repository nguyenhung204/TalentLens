import { apiJson } from '@/lib/api-client';
import type { TrendMetric, TrendRange, TrendResult } from './trend-types';

/** `GET /admin/ops/trends/:metric?range=` (zero-filled, Vietnam-local buckets). */
export function getTrend(metric: TrendMetric, range: TrendRange): Promise<TrendResult> {
  return apiJson(
    `/admin/ops/trends/${encodeURIComponent(metric)}?range=${encodeURIComponent(range)}`,
    undefined,
    'Không tải được biểu đồ',
  );
}
