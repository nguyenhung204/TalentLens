import { BadRequestException, Injectable } from '@nestjs/common';
import type { TxClient } from './tx-client';
import { AuditLogRepository } from '../database';
import type {
  AdminAuditFilter,
  AdminAuditRow,
} from '../database/repositories/audit-log.repository';
import { redactPii } from './pii-redaction';

export const AUDIT_PAGE_DEFAULT = 50;
export const AUDIT_PAGE_MAX = 200;

export interface AuditEntryInput {
  actorUserId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  payload?: Record<string, unknown>;
}

export interface AuditLogFilter {
  actor?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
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

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opaque keyset cursor over (created_at DESC, id DESC). */
export function encodeAuditCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}|${id}`, 'utf8').toString('base64url');
}

export function decodeAuditCursor(cursor: string): {
  createdAt: string;
  id: string;
} {
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const [createdAt, id] = decoded.split('|');
  if (!createdAt || !id || !UUID_RE.test(id) || isNaN(Date.parse(createdAt))) {
    throw new BadRequestException('Invalid cursor');
  }
  return { createdAt, id };
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

/** Validated filter → repository search filter (LIKE patterns escaped). */
export function toAuditSearchFilter(filter: AuditLogFilter): AdminAuditFilter {
  if (filter.entityId && !UUID_RE.test(filter.entityId)) {
    throw new BadRequestException('entityId must be a UUID');
  }
  const actorIsId = Boolean(filter.actor && UUID_RE.test(filter.actor));
  return {
    actorUserId: actorIsId ? filter.actor : undefined,
    actorEmailPattern:
      filter.actor && !actorIsId ? `%${escapeLike(filter.actor)}%` : undefined,
    actionPattern: filter.action ? `${escapeLike(filter.action)}%` : undefined,
    entityType: filter.entityType,
    entityId: filter.entityId,
    from: filter.from,
    to: filter.to,
  };
}

export function toAuditItem(row: AdminAuditRow): AuditLogItem {
  return {
    id: row.id,
    createdAt: toIso(row.created_at),
    actorUserId: row.actor_user_id,
    // The acting operator's own login is shown to admins on purpose: it
    // answers "who did this". Candidate contact data inside payloads is not.
    actorEmail: row.actor_email,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    organizationId: row.organization_id,
    payload: redactPii(row.payload),
  };
}

/**
 * Append-only audit trail for admin operations, and the read side of the
 * console's "Nhật ký" page. Writes never carry raw payloads with PII; reads
 * redact again because older producers wrote whatever they had.
 */
@Injectable()
export class AdminAuditService {
  constructor(private readonly auditLogs: AuditLogRepository) {}

  async record(entry: AuditEntryInput, client?: TxClient): Promise<void> {
    await this.auditLogs.insertAdminEntry(
      {
        actorUserId: entry.actorUserId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        payloadJson: JSON.stringify(redactPii(entry.payload ?? {})),
      },
      client,
    );
  }

  async list(filter: AuditLogFilter): Promise<AuditLogPage> {
    const limit = Math.min(
      AUDIT_PAGE_MAX,
      Math.max(1, Math.floor(filter.limit ?? AUDIT_PAGE_DEFAULT)),
    );
    const result = await this.auditLogs.search({
      ...toAuditSearchFilter(filter),
      cursor: filter.cursor ? decodeAuditCursor(filter.cursor) : undefined,
      // One extra row tells whether another page exists.
      limit: limit + 1,
    });
    const rows = result.slice(0, limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toAuditItem),
      nextCursor:
        result.length > limit && last
          ? // Microsecond precision: a JS Date would truncate to ms and skip
            // rows written within the same millisecond as the page boundary.
            encodeAuditCursor(last.cursor_ts, last.id)
          : null,
    };
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
