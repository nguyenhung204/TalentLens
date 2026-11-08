import { AdminAuditService } from '../../src/admin-ops/admin-audit.service';
import { GetOutboxEventUseCase } from '../../src/admin-ops/application/get-outbox-event.use-case';
import { ListOutboxUseCase } from '../../src/admin-ops/application/list-outbox.use-case';
import { ReplayDeadLetterUseCase } from '../../src/admin-ops/application/replay-dead-letter.use-case';
import { RetryOutboxEventUseCase } from '../../src/admin-ops/application/retry-outbox-event.use-case';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { DeadLetterRepository } from '../../src/database/repositories/dead-letter.repository';
import { OutboxEventRepository } from '../../src/database/repositories/outbox-event.repository';
import { ProcessedEventRepository } from '../../src/database/repositories/processed-event.repository';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const MISSING = '22222222-2222-4222-8222-222222222222';

/** Admin outbox list / detail / retry (job 005 P7) on real PostgreSQL. */
describe('admin outbox SQL (job 005 P7)', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let outbox: OutboxEventRepository;
  let deadLetters: DeadLetterRepository;
  let list: ListOutboxUseCase;
  let get: GetOutboxEventUseCase;
  let retry: RetryOutboxEventUseCase;

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    outbox = new OutboxEventRepository(ctx.db);
    deadLetters = new DeadLetterRepository(ctx.db);
    const audit = new AdminAuditService(new AuditLogRepository(ctx.db));
    const replay = new ReplayDeadLetterUseCase(
      deadLetters,
      outbox,
      new ProcessedEventRepository(ctx.db),
      ctx.tx,
      audit,
    );
    list = new ListOutboxUseCase(outbox);
    get = new GetOutboxEventUseCase(outbox, deadLetters);
    retry = new RetryOutboxEventUseCase(
      outbox,
      deadLetters,
      replay,
      ctx.tx,
      audit,
    );
  });

  async function park(id: string) {
    await ctx.tx.execute((c) =>
      deadLetters.upsertOutboxFailure(c, {
        source: 'api-gateway.outbox',
        eventId: id,
        topic: 'session.created',
        aggregateType: 'session',
        aggregateId: ACTOR,
        eventType: 'session.created',
        payloadJson: '{}',
        errorMessage: 'boom',
        retryCount: 5,
      }),
    );
  }

  it('lists only failed rows, newest first, without payload (AC7.1)', async () => {
    const older = await fx.outboxEvent({ status: 'failed', retryCount: 5 });
    await ctx.db.query(
      `UPDATE outbox_events SET created_at = NOW() - INTERVAL '1 hour' WHERE id = $1`,
      [older],
    );
    const newer = await fx.outboxEvent({ status: 'failed', retryCount: 5 });
    await fx.outboxEvent({ status: 'pending' });
    await fx.outboxEvent({ status: 'processed' });

    const page = await list.execute({
      status: 'failed',
      page: 1,
      pageSize: 20,
    });
    expect(page).toMatchObject({ total: 2, totalPages: 1 });
    expect(page.items.map((i) => i.id)).toEqual([newer, older]);
    expect(page.items[0]).not.toHaveProperty('payload');

    const beyond = await list.execute({ page: 3, pageSize: 1 });
    expect(beyond).toMatchObject({ items: [], total: 2, totalPages: 2 });
    const pending = await list.execute({ status: 'pending' });
    expect(pending.total).toBe(1);
  });

  it('shows the detail with a redacted payload (AC7.1)', async () => {
    const id = await fx.outboxEvent({ status: 'failed' });
    await ctx.db.query(
      `UPDATE outbox_events
          SET payload = '{"candidateEmail":"ann@example.com","note":"mail ann@example.com"}'::jsonb
        WHERE id = $1`,
      [id],
    );
    const detail = await get.execute(id);
    expect(JSON.stringify(detail.payload)).not.toContain('ann@example.com');
    expect(detail.openDeadLetterId).toBeNull();
  });

  it('retries through the open dead letter (AC7.2, via dead_letter)', async () => {
    const id = await fx.outboxEvent({ status: 'failed', retryCount: 5 });
    await park(id);
    expect((await get.execute(id)).openDeadLetterId).not.toBeNull();

    await expect(retry.execute(id, ACTOR)).resolves.toEqual({
      id,
      status: 'pending',
      via: 'dead_letter',
    });
    expect(
      await count(ctx.db, 'outbox_events', 'id = $1 AND status = $2', [
        id,
        'pending',
      ]),
    ).toBe(1);
    expect(
      await count(
        ctx.db,
        'event_dead_letters',
        `event_id = $1 AND resolution = 'replayed'`,
        [id],
      ),
    ).toBe(1);
    expect(
      await count(ctx.db, 'audit_logs', `action = 'dead_letter.replay'`),
    ).toBe(1);
    expect(await count(ctx.db, 'audit_logs')).toBe(1);
  });

  it('retries directly with one outbox.retry audit (AC7.2, via direct)', async () => {
    const id = await fx.outboxEvent({ status: 'failed', retryCount: 5 });
    await expect(retry.execute(id, ACTOR)).resolves.toEqual({
      id,
      status: 'pending',
      via: 'direct',
    });
    expect(
      await count(ctx.db, 'outbox_events', 'id = $1 AND status = $2', [
        id,
        'pending',
      ]),
    ).toBe(1);
    const audit = await ctx.db.query<{
      entity_id: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT entity_id, payload FROM audit_logs WHERE action = 'outbox.retry'`,
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].entity_id).toBe(id);
    expect(audit.rows[0].payload).toMatchObject({ retryCountBefore: 5 });
  });

  it('refuses a pending row (409) and an unknown id (404) without audit (AC7.2)', async () => {
    const pending = await fx.outboxEvent({ status: 'pending' });
    await expect(retry.execute(pending, ACTOR)).rejects.toMatchObject({
      response: { statusCode: 409, code: 'NOT_FAILED' },
    });
    await expect(retry.execute(MISSING, ACTOR)).rejects.toMatchObject({
      status: 404,
    });
    expect(await count(ctx.db, 'audit_logs')).toBe(0);
  });
});
