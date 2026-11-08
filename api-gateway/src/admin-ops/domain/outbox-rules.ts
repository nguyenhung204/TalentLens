/**
 * Admin outbox console (job 005 E3–E5). Keep each dotted literal on a line
 * of its own: the contract scanner treats dotted literals next to messaging
 * words as topic names.
 */
export const AUDIT_OUTBOX_RETRY = 'outbox.retry';
export const AUDIT_ENTITY_OUTBOX = 'outbox_event';

export const OUTBOX_LIST_STATUSES = ['pending', 'failed'] as const;
export type OutboxListStatus = (typeof OUTBOX_LIST_STATUSES)[number];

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

export interface OutboxDetail extends OutboxItem {
  payload: unknown;
  openDeadLetterId: string | null;
}

export interface OutboxRetryResult {
  id: string;
  status: 'pending';
  via: 'dead_letter' | 'direct';
}
