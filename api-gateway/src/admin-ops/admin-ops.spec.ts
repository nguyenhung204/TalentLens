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
    const auditLogs = { search: jest.fn().mockResolvedValue(rows) };
    const service = new AdminAuditService(auditLogs as never);
    const cursor = encodeAuditCursor('2026-10-18T10:00:00.000001Z', SESSION);
    const page = await service.list({
      action: 'dead_letter',
      actor: ACTOR,
      limit: 2,
      cursor,
    });

    expect(auditLogs.search).toHaveBeenCalledWith({
      actorUserId: ACTOR,
      actorEmailPattern: undefined,
      actionPattern: 'dead\\_letter%',
      entityType: undefined,
      entityId: undefined,
      from: undefined,
      to: undefined,
      cursor: { createdAt: '2026-10-18T10:00:00.000001Z', id: SESSION },
      // one extra row to detect another page
      limit: 3,
    });
    expect(page.items).toHaveLength(2);
    expect(page.items[0].payload).toEqual({ candidateEmail: '[redacted]' });
    expect(decodeAuditCursor(page.nextCursor!)).toEqual({
      createdAt: rows[1].cursor_ts,
      id: rows[1].id,
    });
  });

  it('writes redacted payloads', async () => {
    const auditLogs = {
      insertAdminEntry: jest.fn().mockResolvedValue(undefined),
    };
    await new AdminAuditService(auditLogs as never).record({
      actorUserId: ACTOR,
      action: 'x',
      entityType: 'y',
      payload: { note: 'call 0901234567' },
    });
    expect(auditLogs.insertAdminEntry.mock.calls[0][0].payloadJson).toBe(
      JSON.stringify({ note: 'call [redacted]' }),
    );
  });

  it('searches the actor by email when it is not a uuid', async () => {
    const auditLogs = { search: jest.fn().mockResolvedValue([]) };
    await new AdminAuditService(auditLogs as never).list({ actor: 'ad_min' });
    expect(auditLogs.search).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: undefined,
        actorEmailPattern: '%ad\\_min%',
      }),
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
    const client = { sentinel: 'tx-client' };
    const sessionOps = {
      hasTranscriptCorrectionsTable: jest.fn().mockResolvedValue(false),
      listProblemSessions: jest.fn().mockResolvedValue({ rows: [], total: 0 }),
      findMediaManifestRevision: jest
        .fn()
        .mockResolvedValue({ media_manifest_revision: 3 }),
      lockRichMediaJob: jest.fn().mockResolvedValue(job),
      requeueRichMediaJob: jest.fn().mockResolvedValue(undefined),
      enqueueRichMediaJob: jest.fn().mockResolvedValue(undefined),
      findStatusWithQuestionCount: jest
        .fn()
        .mockResolvedValue({ status: sessionStatus, questions: '4' }),
    };
    const processedEvents = {
      markProcessed: jest.fn().mockResolvedValue(undefined),
    };
    const tx = {
      execute: jest.fn((work: (c: unknown) => unknown) => work(client)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const producer = { send: jest.fn().mockResolvedValue([]) };
    const service = new SessionOpsService(
      sessionOps as never,
      processedEvents as never,
      tx as never,
      audit as never,
      producer as never,
    );
    return { service, client, sessionOps, processedEvents, audit, producer };
  }

  it('pages problem sessions on the server and filters by status', async () => {
    const { service, sessionOps } = setup(null);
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
    sessionOps.listProblemSessions.mockResolvedValue({
      rows: Array.from({ length: 20 }, (_, i) => row(i)),
      total: 230,
    });

    const page = await service.listProblemSessions({
      status: 'evaluation_failed',
      page: 2,
      pageSize: 20,
    });

    expect(page).not.toHaveProperty('capped');
    expect(page.items).toHaveLength(20);
    expect(page).toMatchObject({
      total: 230,
      page: 2,
      pageSize: 20,
      totalPages: 12,
    });
    expect(sessionOps.listProblemSessions).toHaveBeenCalledWith(
      expect.objectContaining({
        statuses: ['evaluation_failed'],
        lookbackDays: 30,
        limit: 20,
        offset: 20,
        hasTranscriptCorrections: false,
      }),
    );
    await expect(
      service.listProblemSessions({ status: 'bogus' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('defaults to page 1 of 20 and clamps the lookback to 90 days', async () => {
    const { service, sessionOps } = setup(null);
    const page = await service.listProblemSessions({ days: 365 });
    expect(page).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    });
    expect(sessionOps.listProblemSessions).toHaveBeenCalledWith(
      expect.objectContaining({ lookbackDays: 90, limit: 20, offset: 0 }),
    );
  });

  it('re-arms a failed rich-media job and audits it', async () => {
    const { service, client, audit, sessionOps } = setup({
      status: 'failed',
      lease_expires_at: null,
    });
    const result = await service.retry(SESSION, 'rich_media', ACTOR);
    expect(result.result).toBe('requeued');
    expect(sessionOps.requeueRichMediaJob).toHaveBeenCalledWith(
      client,
      SESSION,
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
    const { service, client, sessionOps } = setup(null);
    expect((await service.retry(SESSION, 'rich_media', ACTOR)).result).toBe(
      'enqueued',
    );
    expect(sessionOps.enqueueRichMediaJob).toHaveBeenCalledWith(
      client,
      SESSION,
      3,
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
    const { service, processedEvents, producer, audit } = setup(null);
    await service.retry(SESSION, 'integrity', ACTOR);
    expect(processedEvents.markProcessed).toHaveBeenCalledTimes(1);
    const [eventId, markedTopic] = processedEvents.markProcessed.mock
      .calls[0] as string[];
    expect(eventId).toMatch(/^admin-retry:/);
    expect(markedTopic).toBe('session.completed');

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
    expect(
      processedEvents.markProcessed.mock.invocationCallOrder.at(-1)!,
    ).toBeLessThan(producer.send.mock.invocationCallOrder[0]);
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
