import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  DeadLetterRepository,
  OutboxEventRepository,
  ProcessedEventRepository,
  TransactionManager,
} from '../database';
import { KAFKA_PRODUCER } from '../outbox';
import { AdminAuditService } from './admin-audit.service';
import { DEAD_LETTER_USE_CASES } from './application/dead-letter-use-cases';
import { DeadLettersService } from './dead-letters.service';
import type { DeadLetterRow } from './dead-letter.types';

/**
 * Characterization of DeadLettersService (job 002 / P10): snapshots the exact
 * HTTP error messages and the side-effect order (processed marker cleared
 * BEFORE the tx; lock -> Kafka republish / outbox re-arm -> markReplayed ->
 * audit all INSIDE the tx, before commit) so the use-case split cannot drift.
 * Goes through the facade so it is valid before and after the split.
 */
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '55555555-5555-4555-8555-555555555555';
const ACTOR = '22222222-2222-4222-8222-222222222222';

function row(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
  return {
    id: ID,
    source: 'kafka.dlq',
    event_id: 'session.completed.dlq:0:42',
    topic: 'session.completed',
    aggregate_type: null,
    aggregate_id: 'sess-1',
    event_type: 'session.completed',
    payload: JSON.stringify({ event_id: 'evt-1', payload: { a: 1 } }),
    error_message: 'boom',
    retry_count: 5,
    failed_at: new Date('2026-10-18T09:00:00Z'),
    resolved_at: null,
    resolution: null,
    resolved_by: null,
    resolution_note: null,
    replay_count: 0,
    last_replayed_at: null,
    origin_service: 'ai-service',
    original_event_id: 'evt-1',
    message_key: 'sess-1',
    headers: { traceparent: 'tp' },
    ...overrides,
  };
}

async function build(
  current: DeadLetterRow | null = row(),
  opts: { producer?: unknown; locked?: DeadLetterRow | null } = {},
) {
  const client = { sentinel: 'tx-client' };
  const commit = jest.fn();
  const deadLetters = {
    findById: jest.fn(async () => current),
    lockByIdNoWait: jest.fn(async () =>
      'locked' in opts ? (opts.locked ?? null) : current,
    ),
    markReplayed: jest.fn(async () => ({ ...current, resolution: 'replayed' })),
    markDiscarded: jest.fn(async () => ({
      ...current,
      resolution: 'discarded',
    })),
    list: jest.fn(),
  };
  const outboxEvents = { resetFailedToPending: jest.fn(async () => 1) };
  const processedEvents = {
    clearGatewayMarker: jest.fn(async () => undefined),
  };
  const tx = {
    execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
      const result = await work(client);
      commit();
      return result;
    }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const producer =
    'producer' in opts
      ? opts.producer
      : { send: jest.fn().mockResolvedValue([]) };
  const moduleRef = await Test.createTestingModule({
    providers: [
      DeadLettersService,
      ...DEAD_LETTER_USE_CASES,
      { provide: DeadLetterRepository, useValue: deadLetters },
      { provide: OutboxEventRepository, useValue: outboxEvents },
      { provide: ProcessedEventRepository, useValue: processedEvents },
      { provide: TransactionManager, useValue: tx },
      { provide: AdminAuditService, useValue: audit },
      { provide: KAFKA_PRODUCER, useValue: producer },
    ],
  }).compile();
  const service = moduleRef.get(DeadLettersService);
  return {
    service,
    client,
    commit,
    deadLetters,
    outboxEvents,
    processedEvents,
    tx,
    audit,
    producer: producer as { send: jest.Mock } | undefined,
  };
}

const order = (fn: jest.Mock, call = 0) => fn.mock.invocationCallOrder[call];

describe('DeadLettersService characterization', () => {
  describe('exact error messages', () => {
    it('400 "Invalid dead letter id" for a malformed id on every mutation', async () => {
      const { service, deadLetters, tx } = await build();
      const expected = new BadRequestException('Invalid dead letter id');
      await expect(service.detail('nope')).rejects.toThrow(expected);
      await expect(service.replay('nope', ACTOR)).rejects.toThrow(expected);
      await expect(service.discard('nope', ACTOR, 'a note')).rejects.toThrow(
        expected,
      );
      await expect(service.replayBatch([ID, 'nope'], ACTOR)).rejects.toThrow(
        expected,
      );
      expect(deadLetters.findById).not.toHaveBeenCalled();
      expect(tx.execute).not.toHaveBeenCalled();
    });

    it('404 "Dead letter not found" when the row is missing before or inside the lock', async () => {
      const missing = await build(null);
      await expect(missing.service.detail(ID)).rejects.toThrow(
        new NotFoundException('Dead letter not found'),
      );
      await expect(missing.service.replay(ID, ACTOR)).rejects.toThrow(
        new NotFoundException('Dead letter not found'),
      );

      const lockedAway = await build(row(), { locked: null });
      await expect(
        lockedAway.service.discard(ID, ACTOR, 'gone'),
      ).rejects.toThrow(new NotFoundException('Dead letter not found'));
      expect(lockedAway.commit).not.toHaveBeenCalled();
    });

    it('409 "Dead letter was discarded and cannot be replayed" (preview and locked row)', async () => {
      const expected = new ConflictException(
        'Dead letter was discarded and cannot be replayed',
      );
      const preview = await build(row({ resolution: 'discarded' }));
      await expect(preview.service.replay(ID, ACTOR)).rejects.toThrow(expected);
      expect(preview.tx.execute).not.toHaveBeenCalled();

      const raced = await build(row(), {
        locked: row({ resolution: 'discarded' }),
      });
      await expect(raced.service.replay(ID, ACTOR)).rejects.toThrow(expected);
      expect(raced.producer!.send).not.toHaveBeenCalled();
      expect(raced.commit).not.toHaveBeenCalled();
    });

    it('409 "Another operator is handling this event" when the NOWAIT lock is lost (55P03)', async () => {
      const { service, deadLetters } = await build();
      deadLetters.lockByIdNoWait.mockImplementation(async () => {
        throw Object.assign(new Error('could not obtain lock'), {
          code: '55P03',
        });
      });
      const expected = new ConflictException(
        'Another operator is handling this event',
      );
      await expect(service.replay(ID, ACTOR)).rejects.toThrow(expected);
      await expect(service.discard(ID, ACTOR, 'a note')).rejects.toThrow(
        expected,
      );
    });

    it('rethrows a non-lock error from inside the tx unchanged', async () => {
      const { service, deadLetters } = await build();
      const boom = Object.assign(new Error('deadlock'), { code: '40P01' });
      deadLetters.markDiscarded.mockRejectedValue(boom);
      await expect(service.discard(ID, ACTOR, 'a note')).rejects.toBe(boom);
    });

    it('400 note message and 409 "Dead letter is already discarded" on discard', async () => {
      const { service, tx } = await build();
      const expected = new BadRequestException(
        'A note of 3-1000 characters is required to discard an event',
      );
      await expect(service.discard(ID, ACTOR, undefined)).rejects.toThrow(
        expected,
      );
      await expect(service.discard(ID, ACTOR, ' ab ')).rejects.toThrow(
        expected,
      );
      await expect(
        service.discard(ID, ACTOR, 'x'.repeat(1001)),
      ).rejects.toThrow(expected);
      expect(tx.execute).not.toHaveBeenCalled();

      const already = await build(row({ resolution: 'discarded' }));
      await expect(already.service.discard(ID, ACTOR, 'again')).rejects.toThrow(
        new ConflictException('Dead letter is already discarded'),
      );
      expect(already.deadLetters.markDiscarded).not.toHaveBeenCalled();
    });

    it('400 batch messages: empty array and more than 100 ids', async () => {
      const { service } = await build();
      await expect(service.replayBatch([], ACTOR)).rejects.toThrow(
        new BadRequestException('ids must be a non-empty array'),
      );
      await expect(service.replayBatch('x', ACTOR)).rejects.toThrow(
        new BadRequestException('ids must be a non-empty array'),
      );
      const many = Array.from(
        { length: 101 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      );
      await expect(service.replayBatch(many, ACTOR)).rejects.toThrow(
        new BadRequestException('At most 100 ids per batch'),
      );
    });

    it('503 "Kafka producer unavailable" and "Could not publish to <topic>: <reason>"', async () => {
      const noProducer = await build(row(), { producer: undefined });
      await expect(noProducer.service.replay(ID, ACTOR)).rejects.toThrow(
        new ServiceUnavailableException('Kafka producer unavailable'),
      );
      expect(noProducer.deadLetters.markReplayed).not.toHaveBeenCalled();

      const failing = await build(row(), {
        producer: {
          send: jest.fn().mockRejectedValue(new Error('broker down')),
        },
      });
      await expect(failing.service.replay(ID, ACTOR)).rejects.toThrow(
        new ServiceUnavailableException(
          'Could not publish to session.completed: broker down',
        ),
      );
      expect(failing.commit).not.toHaveBeenCalled();
    });
  });

  describe('side-effect order', () => {
    it('replay (kafka): marker cleared BEFORE the tx; lock -> publish -> markReplayed -> audit INSIDE the tx, then commit', async () => {
      const ctx = await build(row({ origin_service: 'api-gateway' }));
      const { service, deadLetters, processedEvents, tx, audit, commit } = ctx;
      const producer = ctx.producer!;
      const result = await service.replay(ID, ACTOR);

      expect(processedEvents.clearGatewayMarker).toHaveBeenCalledWith('evt-1');
      expect(order(deadLetters.findById)).toBeLessThan(
        order(processedEvents.clearGatewayMarker),
      );
      expect(order(processedEvents.clearGatewayMarker)).toBeLessThan(
        order(tx.execute),
      );
      expect(order(tx.execute)).toBeLessThan(order(deadLetters.lockByIdNoWait));
      expect(order(deadLetters.lockByIdNoWait)).toBeLessThan(
        order(producer.send),
      );
      expect(order(producer.send)).toBeLessThan(
        order(deadLetters.markReplayed),
      );
      expect(order(deadLetters.markReplayed)).toBeLessThan(order(audit.record));
      expect(order(audit.record)).toBeLessThan(order(commit));
      expect(deadLetters.lockByIdNoWait).toHaveBeenCalledWith(ctx.client, ID);
      expect(deadLetters.markReplayed).toHaveBeenCalledWith(
        ctx.client,
        ID,
        ACTOR,
      );
      expect(audit.record).toHaveBeenCalledWith(
        {
          actorUserId: ACTOR,
          action: 'dead_letter.replay',
          entityType: 'event_dead_letter',
          entityId: ID,
          payload: {
            topic: 'session.completed',
            source: 'kafka.dlq',
            eventId: 'evt-1',
            via: 'kafka',
            replayCount: 1,
            batch: false,
          },
        },
        ctx.client,
      );
      expect(result.status).toBe('replayed');
    });

    it('replay (outbox): resetFailedToPending inside the tx, no Kafka publish, via=outbox', async () => {
      const outboxId = '33333333-3333-4333-8333-333333333333';
      const ctx = await build(
        row({
          source: 'api-gateway.outbox',
          event_id: outboxId,
          origin_service: null,
        }),
      );
      const { service, deadLetters, outboxEvents, processedEvents, audit } =
        ctx;
      await service.replay(ID, ACTOR, true);

      expect(processedEvents.clearGatewayMarker).not.toHaveBeenCalled();
      expect(outboxEvents.resetFailedToPending).toHaveBeenCalledWith(
        ctx.client,
        outboxId,
      );
      expect(order(deadLetters.lockByIdNoWait)).toBeLessThan(
        order(outboxEvents.resetFailedToPending),
      );
      expect(order(outboxEvents.resetFailedToPending)).toBeLessThan(
        order(deadLetters.markReplayed),
      );
      expect(order(audit.record)).toBeLessThan(order(ctx.commit));
      expect(ctx.producer!.send).not.toHaveBeenCalled();
      expect(audit.record.mock.calls[0][0].payload).toEqual(
        expect.objectContaining({ via: 'outbox', batch: true }),
      );
    });

    it('replay (outbox row already re-armed elsewhere) falls back to Kafka', async () => {
      const outboxId = '33333333-3333-4333-8333-333333333333';
      const ctx = await build(
        row({ source: 'api-gateway.outbox', event_id: outboxId }),
      );
      ctx.outboxEvents.resetFailedToPending.mockResolvedValue(0);
      await ctx.service.replay(ID, ACTOR);
      expect(ctx.producer!.send).toHaveBeenCalledTimes(1);
      expect(ctx.audit.record.mock.calls[0][0].payload.via).toBe('kafka');
    });

    it('discard: lock -> markDiscarded -> audit (with client) inside the tx, then commit', async () => {
      const ctx = await build();
      const { service, deadLetters, audit, commit } = ctx;
      const result = await service.discard(ID, ACTOR, '  keep this  ');

      expect(order(deadLetters.lockByIdNoWait)).toBeLessThan(
        order(deadLetters.markDiscarded),
      );
      expect(order(deadLetters.markDiscarded)).toBeLessThan(
        order(audit.record),
      );
      expect(order(audit.record)).toBeLessThan(order(commit));
      expect(deadLetters.findById).not.toHaveBeenCalled();
      expect(deadLetters.markDiscarded).toHaveBeenCalledWith(
        ctx.client,
        ID,
        ACTOR,
        'keep this',
      );
      expect(audit.record).toHaveBeenCalledWith(
        {
          actorUserId: ACTOR,
          action: 'dead_letter.discard',
          entityType: 'event_dead_letter',
          entityId: ID,
          payload: {
            topic: 'session.completed',
            source: 'kafka.dlq',
            eventId: 'evt-1',
            note: 'keep this',
          },
        },
        ctx.client,
      );
      expect(result.status).toBe('discarded');
    });

    it('batch: validates every id first, dedupes, replays sequentially and reports per-id errors by message', async () => {
      const ctx = await build();
      ctx.deadLetters.findById.mockImplementation(async () => row());
      ctx.deadLetters.lockByIdNoWait.mockImplementation(async () =>
        row({ resolution: 'discarded' }),
      );
      const results = await ctx.service.replayBatch([ID, OTHER, ID], ACTOR);
      expect(results).toEqual([
        {
          id: ID,
          ok: false,
          error: 'Dead letter was discarded and cannot be replayed',
        },
        {
          id: OTHER,
          ok: false,
          error: 'Dead letter was discarded and cannot be replayed',
        },
      ]);
      expect(ctx.tx.execute).toHaveBeenCalledTimes(2);
      expect(ctx.deadLetters.findById).toHaveBeenNthCalledWith(1, ID);
      expect(ctx.deadLetters.findById).toHaveBeenNthCalledWith(2, OTHER);
    });
  });
});
