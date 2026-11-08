import { apiJson } from '@/lib/api-client';

export interface WorkerView {
  name: string;
  kind: 'heartbeat' | 'mail' | 'probe';
  host: string | null;
  lastSeenAt: string | null;
  ageSeconds: number | null;
  status: 'up' | 'down' | 'unknown';
  meta: unknown;
}

/** `GET /admin/ops/workers`: heartbeat rows (stale after 60 s) + probed services. */
export function listWorkers(): Promise<{ items: WorkerView[] }> {
  return apiJson('/admin/ops/workers', undefined, 'Không tải được danh sách worker');
}
