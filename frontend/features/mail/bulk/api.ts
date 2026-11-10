import { apiJson } from '@/lib/api-client';
import type { BulkAudience, BulkAudienceInput, BulkContent, BulkSendByFilterResult } from './types';

function postJson<T>(path: string, body: unknown, fallback: string) {
  return apiJson<T>(
    path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    fallback,
  );
}

/** Empty search is left out: the gateway validates every key it receives. */
function withoutEmptyQuery<T extends { q?: string }>(input: T): T {
  const q = input.q?.trim();
  return q ? { ...input, q } : { ...input, q: undefined };
}

export function previewBulkAudience(input: BulkAudienceInput) {
  return postJson<BulkAudience>('/mail/bulk-send/audience', withoutEmptyQuery(input), 'Failed to load recipients');
}

/**
 * Sends to everyone the filter resolves to now. `expected_count` is the number
 * HR confirmed; `expected_hash` is the audience the preview showed. The gateway
 * answers 409 when the audience differs from either.
 */
export function bulkSendByFilter(
  input: BulkAudienceInput & BulkContent & { expected_count: number; expected_hash?: string },
) {
  return postJson<BulkSendByFilterResult>(
    '/mail/bulk-send/by-filter',
    withoutEmptyQuery(input),
    'Failed to send bulk invitation emails',
  );
}
