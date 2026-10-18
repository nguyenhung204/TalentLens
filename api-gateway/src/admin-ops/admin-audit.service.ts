import { BadRequestException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database';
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

interface AuditRow {
  id: string;
  created_at: Date | string;
  cursor_ts: string;
  actor_user_id: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  organization_id: string | null;
  payload: unknown;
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

/**
 * Append-only audit trail for admin operations, and the read side of the
 * console's "Nhật ký" page. Writes never carry raw payloads with PII; reads
 * redact again because older producers wrote whatever they had.
 */
@Injectable()
export class AdminAuditService {
  constructor(private readonly db: DatabaseService) {}

  async record(entry: AuditEntryInput, client?: PoolClient): Promise<void> {
    const sql = `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)`;
    const values = [
      entry.actorUserId,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      JSON.stringify(redactPii(entry.payload ?? {})),
    ];
    if (client) await client.query(sql, values);
    else await this.db.query(sql, values);
  }

  async list(filter: AuditLogFilter): Promise<AuditLogPage> {
    const limit = Math.min(
      AUDIT_PAGE_MAX,
      Math.max(1, Math.floor(filter.limit ?? AUDIT_PAGE_DEFAULT)),
    );
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (clause: (p: string) => string, value: unknown) => {
      values.push(value);
      where.push(clause(`$${values.length}`));
    };

    if (filter.actor) {
      if (UUID_RE.test(filter.actor)) {
        add((p) => `a.actor_user_id = ${p}::uuid`, filter.actor);
      } else {
        add((p) => `u.email ILIKE ${p}`, `%${escapeLike(filter.actor)}%`);
      }
    }
    if (filter.action) {
      add((p) => `a.action ILIKE ${p}`, `${escapeLike(filter.action)}%`);
    }
    if (filter.entityType)
      add((p) => `a.entity_type = ${p}`, filter.entityType);
    if (filter.entityId) {
      if (!UUID_RE.test(filter.entityId)) {
        throw new BadRequestException('entityId must be a UUID');
      }
      add((p) => `a.entity_id = ${p}::uuid`, filter.entityId);
    }
    if (filter.from)
      add((p) => `a.created_at >= ${p}::timestamptz`, filter.from);
    if (filter.to) add((p) => `a.created_at < ${p}::timestamptz`, filter.to);
    if (filter.cursor) {
      const { createdAt, id } = decodeAuditCursor(filter.cursor);
      values.push(createdAt, id);
      where.push(
        `(a.created_at, a.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }
    values.push(limit + 1);

    const result = await this.db.query<AuditRow>(
      `SELECT a.id, a.created_at,
              to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
              a.actor_user_id, u.email AS actor_email,
              a.action, a.entity_type, a.entity_id, a.organization_id, a.payload
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${values.length}`,
      values,
    );
    const rows = result.rows.slice(0, limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map((row) => ({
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
      })),
      nextCursor:
        result.rows.length > limit && last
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
