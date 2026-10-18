import { BadRequestException, ConflictException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../auth/roles/roles.decorator';
import { Role } from '../auth/roles/role.enum';
import { RolesGuard } from '../auth/roles/roles.guard';
import { MailController } from '../mail/mail.controller';
import { AdminOpsController } from './admin-ops.controller';
import {
  AdminAuditService,
  decodeAuditCursor,
  encodeAuditCursor,
} from './admin-audit.service';
import { partitionLag } from './kafka-lag.service';
import { SessionOpsService, issuesOf } from './session-ops.service';

const SESSION = '44444444-4444-4444-8444-444444444444';
const ACTOR = '22222222-2222-4222-8222-222222222222';

describe('AdminOpsController access', () => {
  it('is Admin-only at class level and guarded by RolesGuard', () => {
    const reflector = new Reflector();
    expect(reflector.get(ROLES_KEY, AdminOpsController)).toEqual([Role.Admin]);
    const guards = Reflect.getMetadata(
      '__guards__',
      AdminOpsController,
    ) as unknown[];
    expect(guards).toContain(RolesGuard);
  });

  it('no route overrides the Admin role', () => {
    const reflector = new Reflector();
    const proto = AdminOpsController.prototype as unknown as Record<
      string,
      unknown
    >;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const handler = proto[name] as () => unknown;
      expect(reflector.get(ROLES_KEY, handler)).toBeUndefined();
    }
  });
});

describe('AdminAuditService', () => {
  it('round-trips the keyset cursor with microsecond precision', () => {
    const cursor = encodeAuditCursor('2026-10-18T09:00:00.123456Z', SESSION);
    expect(decodeAuditCursor(cursor)).toEqual({
      createdAt: '2026-10-18T09:00:00.123456Z',
      id: SESSION,
    });
    expect(() => decodeAuditCursor('garbage')).toThrow(BadRequestException);
  });

  it('pages by (created_at, id) and returns nextCursor only when more rows exist', async () => {
    const rows = [0, 1, 2].map((i) => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      created_at: new Date('2026-10-18T09:00:00Z'),
      cursor_ts: `2026-10-18T09:00:00.00000${i}Z`,
      actor_user_id: ACTOR,
      actor_email: 'admin@example.com',
      action: 'dead_letter.replay',
      entity_type: 'event_dead_letter',
      entity_id: null,
      organization_id: null,
      payload: { candidateEmail: 'x@y.vn' },
    }));
    const db = { query: jest.fn().mockResolvedValue({ rows }) };
    const service = new AdminAuditService(db as never);
    const cursor = encodeAuditCursor('2026-10-18T10:00:00.000001Z', SESSION);
    const page = await service.list({
      action: 'dead_letter',
      actor: ACTOR,
      limit: 2,
      cursor,
    });

    const [sql, values] = db.query.mock.calls[0];
    expect(sql).toContain('a.actor_user_id = $1::uuid');
    expect(sql).toContain('a.action ILIKE $2');
    expect(sql).toContain('(a.created_at, a.id) < ($3::timestamptz, $4::uuid)');
    expect(sql).toContain('ORDER BY a.created_at DESC, a.id DESC');
    expect(values).toEqual([
      ACTOR,
      'dead\\_letter%',
      '2026-10-18T10:00:00.000001Z',
      SESSION,
      3,
    ]);
    expect(page.items).toHaveLength(2);
    expect(page.items[0].payload).toEqual({ candidateEmail: '[redacted]' });
    expect(decodeAuditCursor(page.nextCursor!)).toEqual({
      createdAt: rows[1].cursor_ts,
      id: rows[1].id,
    });
  });

  it('writes redacted payloads', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await new AdminAuditService(db as never).record({
      actorUserId: ACTOR,
      action: 'x',
      entityType: 'y',
      payload: { note: 'call 0901234567' },
    });
    expect(db.query.mock.calls[0][1][4]).toBe(
      JSON.stringify({ note: 'call [redacted]' }),
    );
  });
});

describe('MailController monitor actions', () => {
  it('rejects an unknown queue action with 400, not 500', () => {
    const queueAdmin = { adminQueueAction: jest.fn() };
    const controller = new MailController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      queueAdmin as never,
    );
    expect(() =>
      controller.queueAction({ sub: ACTOR } as never, 'drop-all'),
    ).toThrow(BadRequestException);
    expect(queueAdmin.adminQueueAction).not.toHaveBeenCalled();
  });
});

describe('partitionLag', () => {
  it('computes lag, treating -1 as never committed', () => {
    expect(partitionLag('90', '100', '0')).toBe(10);
    expect(partitionLag('-1', '100', '40')).toBe(60);
    expect(partitionLag('120', '100', '0')).toBe(0);
  });
});

describe('SessionOpsService', () => {
  function setup(
    job: { status: string; lease_expires_at: Date | null } | null,
    sessionStatus = 'completed',
  ) {
    const client = {
      query: jest.fn(async (sql: string, _values?: unknown): Promise<any> => {
        if (sql.includes('media_manifest_revision FROM interview_sessions')) {
          return { rows: [{ media_manifest_revision: 3 }] };
        }
        if (sql.includes('FROM rich_media_jobs'))
          return { rows: job ? [job] : [] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const db = {
      query: jest.fn(async (sql: string, _values?: unknown): Promise<any> => {
        if (sql.includes('FROM interview_sessions s WHERE s.id')) {
          return { rows: [{ status: sessionStatus, questions: '4' }] };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const tx = {
      execute: jest.fn((work: (c: unknown) => unknown) => work(client)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const producer = { send: jest.fn().mockResolvedValue([]) };
    const service = new SessionOpsService(
      db as never,
      tx as never,
      audit as never,
      producer as never,
    );
    return { service, client, db, audit, producer };
  }

  it('flags a truncated problem list and filters by status', async () => {
    const { service, db } = setup(null);
    const row = (i: number) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      status: 'evaluation_failed',
      candidate_name: null,
      campaign_title: null,
      completed_at: null,
      created_at: new Date('2026-10-01T00:00:00Z'),
      rich_media_status: null,
      rich_media_error: null,
      rich_media_attempts: null,
      has_integrity: true,
      evaluation_status: 'failed',
      evaluation_error: 'boom',
      transcript_dirty: false,
      integrity_due: false,
    });
    db.query.mockImplementation(async (sql: string): Promise<any> => {
      if (sql.includes('to_regclass')) return { rows: [{ present: false }] };
      return { rows: Array.from({ length: 201 }, (_, i) => row(i)) };
    });

    const page = await service.listProblemSessions('evaluation_failed');

    expect(page.capped).toBe(true);
    expect(page.items).toHaveLength(200);
    expect(page.limit).toBe(200);
    const listCall = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('WITH base'),
    );
    expect((listCall![1] as unknown[])[0]).toEqual(['evaluation_failed']);
    await expect(service.listProblemSessions('bogus')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('re-arms a failed rich-media job and audits it', async () => {
    const { service, client, audit } = setup({
      status: 'failed',
      lease_expires_at: null,
    });
    const result = await service.retry(SESSION, 'rich_media', ACTOR);
    expect(result.result).toBe('requeued');
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'pending', attempt_count = 0"),
      [SESSION],
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'session.retry.rich_media',
        entityId: SESSION,
      }),
      client,
    );
  });

  it('enqueues a missing rich-media job at the session manifest revision', async () => {
    const { service, client } = setup(null);
    expect((await service.retry(SESSION, 'rich_media', ACTOR)).result).toBe(
      'enqueued',
    );
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO rich_media_jobs'),
      [SESSION, 3],
    );
  });

  it('refuses while a live lease is processing the job', async () => {
    const { service } = setup({
      status: 'processing',
      lease_expires_at: new Date(Date.now() + 60_000),
    });
    await expect(
      service.retry(SESSION, 'rich_media', ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('re-triggers integrity with a pre-marked event id so the HR evaluation consumer skips it', async () => {
    const { service, db, producer, audit } = setup(null);
    await service.retry(SESSION, 'integrity', ACTOR);
    const markCall = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO processed_events'),
    );
    expect(markCall).toBeDefined();
    const eventId = (markCall![1] as string[])[0];
    expect(eventId).toMatch(/^admin-retry:/);

    const sent = producer.send.mock.calls[0][0];
    expect(sent.topic).toBe('session.completed');
    const value = JSON.parse(sent.messages[0].value);
    expect(value.event_id).toBe(eventId);
    expect(value.payload).toEqual({
      sessionId: SESSION,
      total_questions: 4,
      adminRetry: 'integrity',
    });
    expect(sent.messages[0].headers['x-replayed-by']).toBe(ACTOR);
    // marker is written before the publish
    expect(db.query.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      producer.send.mock.invocationCallOrder[0],
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'session.retry.integrity' }),
    );
  });

  it('rejects integrity retry before the interview completed, and unknown steps', async () => {
    await expect(
      setup(null, 'interviewing').service.retry(SESSION, 'integrity', ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      setup(null).service.retry(SESSION, 'evaluation', ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('derives issues from a problem row', () => {
    expect(
      issuesOf({
        id: SESSION,
        status: 'evaluation_failed',
        candidate_name: null,
        campaign_title: null,
        completed_at: null,
        created_at: new Date(),
        rich_media_status: 'failed',
        rich_media_error: 'x',
        rich_media_attempts: 5,
        has_integrity: false,
        integrity_due: true,
        evaluation_status: null,
        evaluation_error: null,
        transcript_dirty: true,
      }),
    ).toEqual([
      'rich_media_failed',
      'integrity_missing',
      'evaluation_failed',
      'transcript_needs_reevaluation',
    ]);
  });
});
