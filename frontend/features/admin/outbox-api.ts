import { adminJson } from './admin-request';
import type { Paginated } from './users-types';

export type OutboxListStatus = 'pending' | 'failed';

/** One outbox row (E3); the list never carries the payload. */
export interface OutboxItem {
  id: string;
  topic: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  status: string;
  retryCount: number;
  errorMessage: string | null;
  createdAt: string;
  nextAttemptAt: string | null;
}

/** E4: item + redacted payload + the open dead letter that parks it, if any. */
export interface OutboxDetail extends OutboxItem {
  payload: unknown;
  openDeadLetterId: string | null;
}

export interface OutboxRetryResult {
  id: string;
  status: 'pending';
  via: 'dead_letter' | 'direct';
}

const outboxPath = (id: string) => `/admin/ops/outbox/${encodeURIComponent(id)}`;

export function listOutbox(q: {
  status: OutboxListStatus;
  topic?: string;
  page: number;
  pageSize: number;
}): Promise<Paginated<OutboxItem>> {
  const query = new URLSearchParams({ status: q.status, page: String(q.page), pageSize: String(q.pageSize) });
  if (q.topic) query.set('topic', q.topic);
  return adminJson(`/admin/ops/outbox?${query.toString()}`, undefined, 'Không tải được outbox');
}

export function getOutboxEvent(id: string): Promise<OutboxDetail> {
  return adminJson(outboxPath(id), undefined, 'Không tải được sự kiện outbox');
}

export function retryOutboxEvent(id: string): Promise<OutboxRetryResult> {
  return adminJson(`${outboxPath(id)}/retry`, { method: 'POST' }, 'Không thử lại được sự kiện');
}
