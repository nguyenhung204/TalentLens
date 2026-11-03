import { ConfigService } from '@nestjs/config';
import * as kafkajs from 'kafkajs';
import { DeadLetterRepository } from '../../src/database/repositories/dead-letter.repository';
import { OutboxEventRepository } from '../../src/database/repositories/outbox-event.repository';
import { OutboxRelayWorker } from '../../src/outbox/outbox-relay.worker';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

interface OutboxRow {
  id: string;
  status: string;
  retry_count: number;
  error_message: string | null;
  lease_token: string | null;
  next_attempt_at: Date;
  processed_at: Date | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TOKEN_A = '00000000-0000-4000-8000-00000000000a';
const TOKEN_B = '00000000-0000-4000-8000-00000000000b';

describe('outbox on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let outbox: OutboxEventRepository;
  let deadLetters: DeadLetterRepository;

  const row = async (id: string): Promise<OutboxRow> =>
    (
      await ctx.db.query<OutboxRow>(
        `SELECT id, status, retry_count, error_message, lease_token,
                next_attempt_at, processed_at
           FROM outbox_events WHERE id = $1`,
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
    outbox = new OutboxEventRepository(ctx.db);
    deadLetters = new DeadLetterRepository(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => resetDatabase(ctx.db));

  describe('OutboxEventRepository.claimBatch', () => {
    it('two parallel claims never return the same row (FOR UPDATE SKIP LOCKED)', async () => {
      for (let i = 0; i < 20; i += 1) await fx.outboxEvent();

      const [a, b] = await Promise.all([
        outbox.claimBatch(12, TOKEN_A, 60),
        outbox.claimBatch(12, TOKEN_B, 60),
      ]);

      const ids = [...a, ...b].map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(20);
      expect(a.every((e) => e.lease_token === TOKEN_A)).toBe(true);
      expect(b.every((e) => e.lease_token === TOKEN_B)).toBe(true);
    });

    it('skips rows locked by another open transaction instead of waiting', async () => {
      const locked = await fx.outboxEvent();
      const free = await fx.outboxEvent();

      let release!: () => void;
      const hold = new Promise<void>((resolve) => (release = resolve));
      let lockTaken!: () => void;
      const taken = new Promise<void>((resolve) => (lockTaken = resolve));
      const holder = ctx.tx.execute(async (client) => {
        await client.query(
          'SELECT id FROM outbox_events WHERE id = $1 FOR UPDATE',
          [locked],
        );
        lockTaken();
        await hold;
      });
      await taken;

      const started = Date.now();
      const claimed = await outbox.claimBatch(10, TOKEN_A, 60);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(claimed.map((e) => e.id)).toEqual([free]);

      release();
      await holder;
    });

    it('only claims due pending rows, ordered data comes back with due_at', async () => {
      const due = await fx.outboxEvent({ nextAttemptInSeconds: -5 });
      await fx.outboxEvent({ nextAttemptInSeconds: 600 }); // not due
      await fx.outboxEvent({ status: 'processed' });
      await fx.outboxEvent({ status: 'failed' });

      const claimed = await outbox.claimBatch(10, TOKEN_A, 60);
      expect(claimed.map((e) => e.id)).toEqual([due]);
      expect(claimed[0].due_at).toBeInstanceOf(Date);
      const after = await row(due);
      expect(after.lease_token).toBe(TOKEN_A);
      expect(after.next_attempt_at.getTime()).toBeGreaterThan(
        Date.now() + 50_000,
      );
    });

    it('a lapsed lease makes the row claimable again and fences the old token', async () => {
      const id = await fx.outboxEvent();
      const first = await outbox.claimBatch(5, TOKEN_A, 1);
      expect(first.map((e) => e.id)).toEqual([id]);
      expect(await outbox.claimBatch(5, TOKEN_B, 60)).toEqual([]); // still leased

      await sleep(1300); // lease (1s) expires
      const second = await outbox.claimBatch(5, TOKEN_B, 60);
      expect(second.map((e) => e.id)).toEqual([id]);
      expect(second[0].lease_token).toBe(TOKEN_B);

      await outbox.markProcessed([id], TOKEN_A); // stale holder: ignored
      expect((await row(id)).status).toBe('pending');
      await outbox.markProcessed([id], TOKEN_B);
      expect((await row(id)).status).toBe('processed');
    });
  });

  describe('settle operations are guarded by lease_token', () => {
    it('markProcessed with the wrong token writes nothing; the right token does', async () => {
      const id = await fx.outboxEvent({ leaseToken: TOKEN_A });
      await outbox.markProcessed([id], TOKEN_B);
      let r = await row(id);
      expect(r.status).toBe('pending');
      expect(r.lease_token).toBe(TOKEN_A);
      expect(r.processed_at).toBeNull();

      await outbox.markProcessed([id], TOKEN_A);
      r = await row(id);
      expect(r.status).toBe('processed');
      expect(r.lease_token).toBeNull();
      expect(r.processed_at).not.toBeNull();
    });

    it('scheduleRetry with the wrong token writes nothing; the right token releases the lease', async () => {
      const id = await fx.outboxEvent({ leaseToken: TOKEN_A });
      await outbox.scheduleRetry(id, TOKEN_B, 3, 'nope', 5000);
      let r = await row(id);
      expect(r.retry_count).toBe(0);
      expect(r.lease_token).toBe(TOKEN_A);

      await outbox.scheduleRetry(id, TOKEN_A, 3, 'broker down', 60_000);
      r = await row(id);
      expect(r.retry_count).toBe(3);
      expect(r.error_message).toBe('broker down');
      expect(r.lease_token).toBeNull();
      expect(r.status).toBe('pending');
      expect(r.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 50_000);
    });

    it('markFailed with the wrong token updates 0 rows; the right token fails the row', async () => {
      const id = await fx.outboxEvent({ leaseToken: TOKEN_A, retryCount: 4 });
      const wrong = await ctx.tx.execute((c) =>
        outbox.markFailed(c, id, TOKEN_B, 5, 'x'),
      );
      expect(wrong).toBe(0);
      expect((await row(id)).status).toBe('pending');

      const right = await ctx.tx.execute((c) =>
        outbox.markFailed(c, id, TOKEN_A, 5, 'final'),
      );
      expect(right).toBe(1);
      const r = await row(id);
      expect(r.status).toBe('failed');
      expect(r.retry_count).toBe(5);
      expect(r.lease_token).toBeNull();
    });

    it('resetFailedToPending only revives failed rows', async () => {
      const failed = await fx.outboxEvent({ status: 'failed', retryCount: 5 });
      const pending = await fx.outboxEvent();
      await ctx.tx.execute(async (c) => {
        expect(await outbox.resetFailedToPending(c, failed)).toBe(1);
        expect(await outbox.resetFailedToPending(c, pending)).toBe(0);
      });
      const r = await row(failed);
      expect(r.status).toBe('pending');
      expect(r.retry_count).toBe(0);
    });
  });

  describe('markFailed + dead-letter share one transaction', () => {
    const upsert = (
      c: Parameters<DeadLetterRepository['upsertOutboxFailure']>[0],
      id: string,
    ) =>
      deadLetters.upsertOutboxFailure(c, {
        source: 'api-gateway.outbox',
        eventId: id,
        topic: 't',
        aggregateType: 'session',
        aggregateId: '11111111-1111-4111-8111-111111111111',
        eventType: 'x',
        payloadJson: '{}',
        errorMessage: 'boom',
        retryCount: 5,
      });

    it('commits both rows together', async () => {
      const id = await fx.outboxEvent({ leaseToken: TOKEN_A, retryCount: 4 });
      await ctx.tx.execute(async (c) => {
        await outbox.markFailed(c, id, TOKEN_A, 5, 'boom');
        await upsert(c, id);
      });
      expect((await row(id)).status).toBe('failed');
      expect(
        await count(ctx.db, 'event_dead_letters', 'event_id = $1', [id]),
      ).toBe(1);
    });

    it('rolls back BOTH when the transaction fails after markFailed', async () => {
      const id = await fx.outboxEvent({ leaseToken: TOKEN_A, retryCount: 4 });
      await expect(
        ctx.tx.execute(async (c) => {
          await outbox.markFailed(c, id, TOKEN_A, 5, 'boom');
          await upsert(c, id);
          throw new Error('crash between the two writes and commit');
        }),
      ).rejects.toThrow('crash between');
      const r = await row(id);
      expect(r.status).toBe('pending');
      expect(r.lease_token).toBe(TOKEN_A);
      expect(await count(ctx.db, 'event_dead_letters')).toBe(0);
    });

    it('rolls back markFailed when the dead-letter insert itself is rejected by the database', async () => {
      const id = await fx.outboxEvent({ leaseToken: TOKEN_A, retryCount: 4 });
      await expect(
        ctx.tx.execute(async (c) => {
          await outbox.markFailed(c, id, TOKEN_A, 5, 'boom');
          await deadLetters.upsertOutboxFailure(c, {
            source: null as unknown as string, // NOT NULL violation
            eventId: id,
            topic: 't',
            aggregateType: 'session',
            aggregateId: 'agg-1',
            eventType: 'x',
            payloadJson: '{}',
            errorMessage: 'boom',
            retryCount: 5,
          });
        }),
      ).rejects.toThrow();
      expect((await row(id)).status).toBe('pending');
      expect(await count(ctx.db, 'event_dead_letters')).toBe(0);
    });
  });

  describe('OutboxRelayWorker.poll end to end (real repositories, fake Kafka)', () => {
    function makeWorker(send: jest.Mock, deadLetterRepo = deadLetters) {
      const producer = {
        send,
        sendBatch: jest.fn((arg: { topicMessages: unknown[] }) =>
          send(arg.topicMessages[0]),
        ),
      } as unknown as kafkajs.Producer;
      const config = { get: () => undefined } as unknown as ConfigService;
      return new OutboxRelayWorker(
        outbox,
        deadLetterRepo,
        ctx.tx,
        producer,
        config,
      );
    }

    it('claim -> publish -> settle: processed rows carry no lease', async () => {
      const id = await fx.outboxEvent({ topic: 'session.created' });
      const send = jest.fn().mockResolvedValue(undefined);
      await makeWorker(send).poll();

      expect(send).toHaveBeenCalledTimes(1);
      const r = await row(id);
      expect(r.status).toBe('processed');
      expect(r.lease_token).toBeNull();
    });

    it('publish failure schedules a retry with backoff and releases the lease', async () => {
      const id = await fx.outboxEvent({ eventType: 'other', topic: 'other' });
      const send = jest.fn().mockRejectedValue(new Error('broker down'));
      await makeWorker(send).poll();

      const r = await row(id);
      expect(r.status).toBe('pending');
      expect(r.retry_count).toBe(1);
      expect(r.error_message).toBe('broker down');
      expect(r.lease_token).toBeNull();
      expect(r.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 1000);
    });

    it('exhausted retries mark the row failed and write the dead letter together', async () => {
      const id = await fx.outboxEvent({
        eventType: 'other',
        topic: 'other',
        retryCount: 4,
      });
      const send = jest.fn().mockRejectedValue(new Error('still down'));
      await makeWorker(send).poll();

      const r = await row(id);
      expect(r.status).toBe('failed');
      expect(r.retry_count).toBe(5);
      const dl = await ctx.db.query<{ source: string; retry_count: number }>(
        `SELECT source, retry_count FROM event_dead_letters WHERE event_id = $1`,
        [id],
      );
      expect(dl.rows).toEqual([
        { source: 'api-gateway.outbox', retry_count: 5 },
      ]);
    });

    it('a dead-letter failure rolls markFailed back; the lease is left to expire', async () => {
      const id = await fx.outboxEvent({
        eventType: 'other',
        topic: 'other',
        retryCount: 4,
      });
      const broken = Object.create(deadLetters) as DeadLetterRepository;
      broken.upsertOutboxFailure = jest
        .fn()
        .mockRejectedValue(new Error('dead letter write failed'));
      const send = jest.fn().mockRejectedValue(new Error('still down'));
      await makeWorker(send, broken).poll();

      const r = await row(id);
      expect(r.status).toBe('pending'); // markFailed rolled back
      expect(r.lease_token).not.toBeNull(); // lease still held until it lapses
      expect(await count(ctx.db, 'event_dead_letters')).toBe(0);
    });

    it('session.created is never failed: capped retry count and 5 minute delay', async () => {
      const id = await fx.outboxEvent({
        eventType: 'session.created',
        topic: 'session.created',
        retryCount: 4,
      });
      const send = jest.fn().mockRejectedValue(new Error('workflow down'));
      await makeWorker(send).poll();

      const r = await row(id);
      expect(r.status).toBe('pending');
      expect(r.retry_count).toBe(4);
      expect(r.lease_token).toBeNull();
      expect(r.next_attempt_at.getTime()).toBeGreaterThan(
        Date.now() + 4 * 60 * 1000,
      );
      expect(await count(ctx.db, 'event_dead_letters')).toBe(0);
    });
  });
});
