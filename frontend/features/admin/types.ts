/** Mirrors api-gateway/src/admin-ops (P7). */

export type ProbeState = 'up' | 'down' | 'unknown';

export interface ConsumerGroupLag {
  groupId: string;
  totalLag: number;
  topics: Array<{ topic: string; lag: number }>;
}

export interface OpsStatus {
  collectedAt: string;
  dependencies: Record<string, { status: ProbeState; error?: string; latencyMs?: number }>;
  workers: Record<string, { status: ProbeState; detail?: string; lastSeenAt?: string }>;
  kafka: { available: boolean; error?: string; groups: ConsumerGroupLag[]; collectedAt: string };
  liveSessions: { active: number; capacity: number; mode: string };
  richMedia: Record<string, number>;
  outbox: { pending: number; failed: number; oldestPendingAt: string | null };
  deadLetters: { open: number; byTopic: Array<{ topic: string; count: number }> };
  mail: {
    queue?: Record<string, number>;
    workerOnline?: boolean;
    failed?: number;
    oldestQueued?: string | null;
  } | null;
  pipeline24h: { evaluating: number; evaluationFailed: number; integrityMissing: number };
  errors: string[];
}

export type DeadLetterStatus = 'open' | 'replayed' | 'discarded';

export interface DeadLetterSummary {
  id: string;
  source: string;
  originService: string | null;
  topic: string;
  eventId: string;
  eventType: string | null;
  aggregateId: string | null;
  errorMessage: string;
  retryCount: number;
  failedAt: string;
  status: DeadLetterStatus;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  replayCount: number;
  lastReplayedAt: string | null;
}

export interface DeadLetterDetail extends DeadLetterSummary {
  payload: unknown;
  headers: Record<string, unknown>;
  messageKey: string | null;
  replayable: boolean;
}

export interface DeadLetterPage {
  items: DeadLetterSummary[];
  total: number;
  limit: number;
  offset: number;
  topics: string[];
}

export interface DeadLetterFilter {
  status?: DeadLetterStatus | 'all';
  topic?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface BatchReplayResult {
  id: string;
  ok: boolean;
  error?: string;
}

export interface AuditLogItem {
  id: string;
  createdAt: string;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  organizationId: string | null;
  payload: unknown;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  nextCursor: string | null;
}

export interface AuditLogFilter {
  actor?: string;
  action?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

/** Numbered-page mode of `GET /admin/ops/audit-logs` (max 10 000 rows deep). */
export interface AuditLogPageQuery extends Omit<AuditLogFilter, 'cursor' | 'limit'> {
  page: number;
  pageSize: number;
}

export type SessionIssue =
  | 'rich_media_failed'
  | 'integrity_missing'
  | 'evaluation_failed'
  | 'transcript_needs_reevaluation';

export interface ProblemSession {
  sessionId: string;
  status: string;
  candidateName: string | null;
  campaignTitle: string | null;
  completedAt: string | null;
  createdAt: string;
  issues: SessionIssue[];
  richMediaStatus: string | null;
  richMediaError: string | null;
  richMediaAttempts: number | null;
  evaluationStatus: string | null;
  evaluationError: string | null;
}

/** Server-paged admin list (`page` starts at 1). */
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** `GET /admin/ops/sessions`: newest first, paged on the server. */
export type ProblemSessionPage = Paginated<ProblemSession>;

export interface ProblemSessionQuery {
  status?: string;
  days?: number;
  page: number;
  pageSize: number;
}

/** Post-interview statuses the problem list can be filtered by. */
export const PROBLEM_SESSION_STATUSES = [
  'awaiting_media',
  'completed',
  'evaluating',
  'evaluation_failed',
  'media_failed',
  'system_failed',
] as const;

export type SessionRetryStep = 'rich_media' | 'integrity';
