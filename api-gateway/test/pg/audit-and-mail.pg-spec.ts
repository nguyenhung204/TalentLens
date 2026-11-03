import { AdminAuditService } from '../../src/admin-ops/admin-audit.service';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { MailDeliveryRepository } from '../../src/database/repositories/mail-delivery.repository';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

describe('audit log search + mail delivery SQL on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let auditRepo: AuditLogRepository;
  let audit: AdminAuditService;
  let mail: MailDeliveryRepository;

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
    auditRepo = new AuditLogRepository(ctx.db);
    audit = new AdminAuditService(auditRepo);
    mail = new MailDeliveryRepository(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => resetDatabase(ctx.db));

  describe('AuditLogRepository.search (review-tester M2: SQL assertions lost in the move)', () => {
    let alice: { id: string };
    let bob: { id: string };
    const entityA = '11111111-1111-4111-8111-111111111111';
    const entityB = '22222222-2222-4222-8222-222222222222';

    async function log(
      actor: string,
      action: string,
      entityType: string,
      entityId: string | null,
      createdAt: string,
      id?: string,
    ) {
      await ctx.db.query(
        `INSERT INTO audit_logs (id, actor_user_id, action, entity_type, entity_id, payload, created_at)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, '{}'::jsonb, $6::timestamptz)`,
        [id ?? null, actor, action, entityType, entityId, createdAt],
      );
    }

    beforeEach(async () => {
      alice = await fx.user('alice@ops.test', ['admin']);
      bob = await fx.user('bob@other.test', ['admin']);
      await log(
        alice.id,
        'settings.bulk_update',
        'platform_settings',
        null,
        '2026-01-01T10:00:00Z',
      );
      await log(
        alice.id,
        'dead_letter.replay',
        'dead_letter',
        entityA,
        '2026-01-02T10:00:00Z',
      );
      await log(
        bob.id,
        'dead_letter.discard',
        'dead_letter',
        entityB,
        '2026-01-03T10:00:00Z',
      );
      await log(
        bob.id,
        'settings_x.bulk',
        'platform_settings',
        null,
        '2026-01-04T10:00:00Z',
      );
    });

    const actions = async (filter: Parameters<AdminAuditService['list']>[0]) =>
      (await audit.list(filter)).items.map((i) => i.action);

    it('orders newest first', async () => {
      expect(await actions({})).toEqual([
        'settings_x.bulk',
        'dead_letter.discard',
        'dead_letter.replay',
        'settings.bulk_update',
      ]);
    });

    it('filters by actor id (exact) and by actor e-mail fragment (ILIKE)', async () => {
      expect(await actions({ actor: alice.id })).toEqual([
        'dead_letter.replay',
        'settings.bulk_update',
      ]);
      expect(await actions({ actor: 'BOB@OTHER' })).toEqual([
        'settings_x.bulk',
        'dead_letter.discard',
      ]);
    });

    it('matches action by case-insensitive prefix and escapes LIKE wildcards', async () => {
      expect(await actions({ action: 'DEAD_LETTER' })).toEqual([
        'dead_letter.discard',
        'dead_letter.replay',
      ]);
      // "_" must be literal: "settings_x" must not match "settings.bulk_update"
      expect(await actions({ action: 'settings_x' })).toEqual([
        'settings_x.bulk',
      ]);
    });

    it('filters by entity type, entity id and half-open time range [from, to)', async () => {
      expect(await actions({ entityType: 'platform_settings' })).toEqual([
        'settings_x.bulk',
        'settings.bulk_update',
      ]);
      expect(await actions({ entityId: entityA })).toEqual([
        'dead_letter.replay',
      ]);
      expect(
        await actions({
          from: '2026-01-02T10:00:00Z',
          to: '2026-01-04T10:00:00Z',
        }),
      ).toEqual(['dead_letter.discard', 'dead_letter.replay']);
    });

    it('pages with a keyset cursor without skipping or repeating rows, even at identical timestamps', async () => {
      for (let i = 0; i < 5; i += 1) {
        await log(
          alice.id,
          `tie.${i}`,
          'tie',
          null,
          '2026-02-01T00:00:00.123456Z',
          `00000000-0000-4000-8000-00000000000${i}`,
        );
      }
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await audit.list({ limit: 2, cursor });
        seen.push(...page.items.map((i) => i.action));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 10);

      expect(seen).toHaveLength(9);
      expect(new Set(seen).size).toBe(9);
      expect(seen.slice(0, 5)).toEqual([
        'tie.4',
        'tie.3',
        'tie.2',
        'tie.1',
        'tie.0',
      ]);
      expect(seen.slice(5)).toEqual([
        'settings_x.bulk',
        'dead_letter.discard',
        'dead_letter.replay',
        'settings.bulk_update',
      ]);
    });

    it('record() stores the actor/entity columns', async () => {
      await audit.record({
        actorUserId: alice.id,
        action: 'x.y',
        entityType: 'thing',
        entityId: entityA,
        payload: { note: 'hi' },
      });
      expect(
        await count(ctx.db, 'audit_logs', `action = 'x.y' AND entity_id = $1`, [
          entityA,
        ]),
      ).toBe(1);
    });
  });

  describe('MailDeliveryRepository.applyWebhookStatus (review-tester M1)', () => {
    async function delivery(status: string, providerMessageId = 'msg-1') {
      const owner = await fx.user();
      const org = await fx.org(owner.id);
      const r = await ctx.db.query<{ id: string }>(
        `INSERT INTO email_deliveries
           (organization_id, recipient, sender, subject, body, idempotency_key, status, provider_message_id)
         VALUES ($1, 'to@x.test', 'from@x.test', 's', 'b', gen_random_uuid()::text, $2, $3) RETURNING id`,
        [org, status, providerMessageId],
      );
      return r.rows[0].id;
    }
    const read = async (id: string) =>
      (
        await ctx.db.query<{
          status: string;
          delivered_at: Date | null;
          failed_at: Date | null;
        }>(
          `SELECT status, delivered_at, failed_at FROM email_deliveries WHERE id = $1`,
          [id],
        )
      ).rows[0];

    it('executes on PostgreSQL 16 (the $2::text casts resolve the parameter-type conflict) and stamps delivered_at', async () => {
      const id = await delivery('SENT');
      await mail.applyWebhookStatus('msg-1', 'DELIVERED', ['SENT']);
      const row = await read(id);
      expect(row.status).toBe('DELIVERED');
      expect(row.delivered_at).not.toBeNull();
      expect(row.failed_at).toBeNull();
    });

    it.each(['BOUNCED', 'COMPLAINED'])(
      '%s stamps failed_at',
      async (status) => {
        const id = await delivery('DELIVERED');
        await mail.applyWebhookStatus('msg-1', status, ['SENT', 'DELIVERED']);
        const row = await read(id);
        expect(row.status).toBe(status);
        expect(row.failed_at).not.toBeNull();
      },
    );

    it('never moves a row whose current status is not in the allowed list (no downgrade of a final state)', async () => {
      const id = await delivery('BOUNCED');
      await mail.applyWebhookStatus('msg-1', 'DELIVERED', ['SENT']);
      expect((await read(id)).status).toBe('BOUNCED');
    });

    it('only touches the matching provider_message_id of provider resend', async () => {
      const a = await delivery('SENT', 'msg-1');
      const b = await delivery('SENT', 'msg-2');
      await mail.applyWebhookStatus('msg-1', 'DELIVERED', ['SENT']);
      expect((await read(a)).status).toBe('DELIVERED');
      expect((await read(b)).status).toBe('SENT');
    });

    it('insertWebhookEvent dedupes on (provider, provider_event_id)', async () => {
      expect(
        await mail.insertWebhookEvent(
          'evt-1',
          'email.delivered',
          'msg-1',
          '{}',
        ),
      ).toBe(true);
      expect(
        await mail.insertWebhookEvent(
          'evt-1',
          'email.delivered',
          'msg-1',
          '{}',
        ),
      ).toBe(false);
      expect(await count(ctx.db, 'email_webhook_events')).toBe(1);
    });

    it('markFailure and claimForProcessing run against the real constraints', async () => {
      const id = await delivery('QUEUED');
      const claimed = await mail.claimForProcessing(id);
      expect(claimed?.id).toBe(id);
      expect(await mail.claimForProcessing(id)).toBeNull(); // already PROCESSING
      await mail.markFailure(id, 'smtp 500', true);
      expect((await read(id)).status).toBe('RETRY_WAIT');
      await mail.markFailure(id, 'bad address', false);
      const row = await read(id);
      expect(row.status).toBe('FAILED');
      expect(row.failed_at).not.toBeNull();
    });
  });
});
