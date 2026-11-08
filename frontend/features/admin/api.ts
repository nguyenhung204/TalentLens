import { apiJson } from '@/lib/api-client';
import type {
  AuditLogFilter,
  AuditLogItem,
  AuditLogPageQuery,
  Paginated,
  ProblemSessionQuery,
  AuditLogPage,
  BatchReplayResult,
  DeadLetterDetail,
  DeadLetterFilter,
  DeadLetterPage,
  DeadLetterSummary,
  OpsStatus,
  ProblemSessionPage,
  SessionRetryStep,
} from './types';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function getOpsStatus(): Promise<OpsStatus> {
  return apiJson('/admin/ops/status', undefined, 'Không tải được trạng thái hệ thống');
}

export function listDeadLetters(filter: DeadLetterFilter): Promise<DeadLetterPage> {
  return apiJson(
    `/admin/ops/dead-letters${query({ ...filter })}`,
    undefined,
    'Không tải được hàng đợi lỗi',
  );
}

export function getDeadLetter(id: string): Promise<DeadLetterDetail> {
  return apiJson(`/admin/ops/dead-letters/${encodeURIComponent(id)}`, undefined, 'Không tải được chi tiết');
}

export function replayDeadLetter(id: string): Promise<DeadLetterSummary> {
  return apiJson(
    `/admin/ops/dead-letters/${encodeURIComponent(id)}/replay`,
    { method: 'POST' },
    'Phát lại thất bại',
  );
}

export function discardDeadLetter(id: string, note: string): Promise<DeadLetterSummary> {
  return apiJson(
    `/admin/ops/dead-letters/${encodeURIComponent(id)}/discard`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ note }) },
    'Bỏ qua thất bại',
  );
}

export function replayDeadLetterBatch(ids: string[]): Promise<{ results: BatchReplayResult[] }> {
  return apiJson(
    '/admin/ops/dead-letters/replay-batch',
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ids }) },
    'Phát lại hàng loạt thất bại',
  );
}

export function listAuditLogs(filter: AuditLogFilter): Promise<AuditLogPage> {
  return apiJson(`/admin/ops/audit-logs${query({ ...filter })}`, undefined, 'Không tải được nhật ký');
}

export function listProblemSessions(q: ProblemSessionQuery): Promise<ProblemSessionPage> {
  return apiJson(`/admin/ops/sessions${query({ ...q })}`, undefined, 'Không tải được danh sách phiên');
}

export function listAuditLogsPage(q: AuditLogPageQuery): Promise<Paginated<AuditLogItem>> {
  return apiJson(`/admin/ops/audit-logs${query({ ...q })}`, undefined, 'Không tải được nhật ký');
}

export function retrySessionStep(sessionId: string, step: SessionRetryStep) {
  return apiJson<{ sessionId: string; step: SessionRetryStep; result: string }>(
    `/admin/ops/sessions/${encodeURIComponent(sessionId)}/retry`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ step }) },
    'Thử lại thất bại',
  );
}

/** Owned by the reports module (R4-T4, contract P6). 409 = already running. */
export function reEvaluateSession(sessionId: string) {
  return apiJson<unknown>(
    `/reports/${encodeURIComponent(sessionId)}/re-evaluate`,
    { method: 'POST' },
    'Đánh giá lại thất bại',
  );
}
