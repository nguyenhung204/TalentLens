import { ConfigService } from '@nestjs/config';
import { OutboxRelayWorker } from './outbox-relay.worker';
import { PoolClient } from 'pg';
import { Producer } from 'kafkajs';
import { OutboxEvent } from './interfaces';
import {
  DeadLetterRepository,
  OutboxEventRepository,
  TransactionManager,
} from '../database';

type Claimed = OutboxEvent & { lease_token: string; due_at: Date };

function makeEvent(overrides: Partial<Claimed> = {}): Claimed {
  const createdAt = overrides.created_at ?? new Date('2024-01-01T00:00:00Z');
  return {
    id: 'event-1',
    aggregate_type: 'profile',
    aggregate_id: 'agg-1',
    event_type: 'user.profile.changed',
    topic: 'user.profile.changed',
    payload: { userId: 'u1', action: 'created' },
    status: 'pending',
    created_at: createdAt,
    processed_at: null,
    retry_count: 0,
    error_message: null,
    next_attempt_at: new Date('2024-01-01T00:02:00Z'),
    lease_token: 'lease-1',
    due_at: createdAt,
    ...overrides,
  };
}

describe('OutboxRelayWorker', () => {
  let worker: OutboxRelayWorker;
  let outboxEvents: jest.Mocked<
    Pick<
      OutboxEventRepository,
      'claimBatch' | 'markProcessed' | 'scheduleRetry' | 'markFailed'
    >
  >;
  let deadLetters: jest.Mocked<
    Pick<DeadLetterRepository, 'upsertOutboxFailure'>
  >;
  let tx: { execute: jest.Mock };
  let mockClient: jest.Mocked<PoolClient>;
  let mockProducer: jest.Mocked<Producer>;
  let config: Record<string, string>;

  const buildWorker = () =>
    new OutboxRelayWorker(
      outboxEvents as unknown as OutboxEventRepository,
      deadLetters as unknown as DeadLetterRepository,
      tx as unknown as TransactionManager,
      mockProducer,
      {
        get: jest.fn((key: string) => config[key]),
      } as unknown as ConfigService,
    );

  beforeEach(() => {
    mockClient = {} as unknown as jest.Mocked<PoolClient>;

    outboxEvents = {
      claimBatch: jest.fn().mockResolvedValue([]),
      markProcessed: jest.fn().mockResolvedValue(undefined),
      scheduleRetry: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(1),
    };
    deadLetters = {
      upsertOutboxFailure: jest.fn().mockResolvedValue(undefined),
    };
    tx = {
      execute: jest.fn((work: (client: PoolClient) => Promise<unknown>) =>
        work(mockClient),
      ),
    };

    mockProducer = {
      send: jest.fn().mockResolvedValue(undefined),
      sendBatch: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<Producer>;

    config = { OUTBOX_POLL_INTERVAL_MS: '1000', OUTBOX_BATCH_SIZE: '10' };
    worker = buildWorker();
  });

  afterEach(() => {
    worker.stopPolling();
    jest.useRealTimers();
  });

  const claimReturns = (rows: Claimed[]) =>
    outboxEvents.claimBatch.mockResolvedValueOnce(rows as never);

  describe('poll', () => {
    it('claims with a lease in one statement and never opens a transaction', async () => {
      claimReturns([]);

      await worker.poll();

      expect(outboxEvents.claimBatch).toHaveBeenCalledTimes(1);
      const [batchSize, leaseToken, leaseSeconds] =
        outboxEvents.claimBatch.mock.calls[0];
      expect(batchSize).toBe(10);
      expect(typeof leaseToken).toBe('string');
      expect(leaseSeconds).toBe(120);
      expect(tx.execute).not.toHaveBeenCalled();
      expect(mockProducer.send).not.toHaveBeenCalled();
    });

    it('publishes a claimed event and marks it processed under its lease', async () => {
      claimReturns([makeEvent()]);

      await worker.poll();

      expect(mockProducer.send).toHaveBeenCalledWith({
        topic: 'user.profile.changed',
        messages: [
          {
            key: 'agg-1',
            value: JSON.stringify({ userId: 'u1', action: 'created' }),
            headers: {
              event_id: 'event-1',
              event_type: 'user.profile.changed',
              aggregate_type: 'profile',
              aggregate_id: 'agg-1',
              created_at: '2024-01-01T00:00:00.000Z',
            },
          },
        ],
      });
      expect(outboxEvents.markProcessed).toHaveBeenCalledWith(
        ['event-1'],
        'lease-1',
      );
    });

    it('records a retry with backoff when Kafka rejects', async () => {
      claimReturns([
        makeEvent({
          id: 'event-2',
          event_type: 'session.created',
          topic: 'session.created',
        }),
      ]);
      mockProducer.send.mockRejectedValueOnce(new Error('Kafka unavailable'));

      await worker.poll();

      expect(outboxEvents.scheduleRetry).toHaveBeenCalledWith(
        'event-2',
        'lease-1',
        1,
        'Kafka unavailable',
        2000,
      );
    });

    it('dead-letters and fails an event after max retries in a short transaction', async () => {
      claimReturns([
        makeEvent({ id: 'event-3', topic: 'cv.uploaded', retry_count: 4 }),
      ]);
      mockProducer.send.mockRejectedValueOnce(
        new Error('Kafka still unavailable'),
      );

      await worker.poll();

      expect(tx.execute).toHaveBeenCalledTimes(1);
      expect(outboxEvents.markFailed).toHaveBeenCalledWith(
        mockClient,
        'event-3',
        'lease-1',
        5,
        'Kafka still unavailable',
      );
      expect(deadLetters.upsertOutboxFailure).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          source: 'api-gateway.outbox',
          eventId: 'event-3',
          topic: 'cv.uploaded',
          retryCount: 5,
          errorMessage: 'Kafka still unavailable',
        }),
      );
    });

    it('retains session.created after max retries for workflow recovery', async () => {
      claimReturns([
        makeEvent({
          id: 'event-session-created',
          event_type: 'session.created',
          topic: 'session.created',
          retry_count: 4,
        }),
      ]);
      mockProducer.send.mockRejectedValueOnce(
        new Error('Kafka still unavailable'),
      );

      await worker.poll();

      expect(outboxEvents.scheduleRetry).toHaveBeenCalledWith(
        'event-session-created',
        'lease-1',
        4,
        'Kafka still unavailable',
        300000,
      );
      expect(outboxEvents.markFailed).not.toHaveBeenCalled();
      expect(deadLetters.upsertOutboxFailure).not.toHaveBeenCalled();
    });

    it('publishes multi-topic batches through sendBatch preserving claim order', async () => {
      claimReturns([
        makeEvent({
          id: 'e2',
          aggregate_id: 'a1',
          topic: 'session.created',
          due_at: new Date('2024-01-01T00:01:00Z'),
        }),
        makeEvent({
          id: 'e1',
          aggregate_id: 'a1',
          due_at: new Date('2024-01-01T00:00:00Z'),
        }),
        makeEvent({
          id: 'e3',
          aggregate_id: 'a1',
          due_at: new Date('2024-01-01T00:00:30Z'),
        }),
      ]);

      await worker.poll();

      expect(mockProducer.send).not.toHaveBeenCalled();
      expect(mockProducer.sendBatch).toHaveBeenCalledTimes(1);
      const { topicMessages } = mockProducer.sendBatch.mock.calls[0][0];
      expect(topicMessages!.map((t) => t.topic)).toEqual([
        'user.profile.changed',
        'session.created',
      ]);
      expect(
        topicMessages![0].messages.map((m) => m.headers?.event_id),
      ).toEqual(['e1', 'e3']);
      expect(outboxEvents.markProcessed).toHaveBeenCalledWith(
        ['e1', 'e3', 'e2'],
        'lease-1',
      );
    });

    it('isolates events one by one when a batch fails for a non-timeout reason', async () => {
      claimReturns([
        makeEvent({ id: 'good' }),
        makeEvent({ id: 'bad', due_at: new Date('2024-01-01T00:00:01Z') }),
      ]);
      mockProducer.send
        .mockRejectedValueOnce(new Error('MESSAGE_TOO_LARGE'))
        .mockResolvedValueOnce(undefined as never)
        .mockRejectedValueOnce(new Error('MESSAGE_TOO_LARGE'));

      await worker.poll();

      expect(mockProducer.send).toHaveBeenCalledTimes(3);
      expect(outboxEvents.markProcessed).toHaveBeenCalledWith(
        ['good'],
        'lease-1',
      );
      expect(outboxEvents.scheduleRetry).toHaveBeenCalledWith(
        'bad',
        'lease-1',
        1,
        'MESSAGE_TOO_LARGE',
        2000,
      );
    });

    it('times out a hung publish, releases the batch for retry and does not stack sends', async () => {
      jest.useFakeTimers();
      config.OUTBOX_PUBLISH_TIMEOUT_MS = '1000';
      worker = buildWorker();
      let resolveSend!: () => void;
      mockProducer.send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSend = () => resolve([]);
          }),
      );
      claimReturns([makeEvent()]);

      const polled = worker.poll();
      await jest.advanceTimersByTimeAsync(1000);
      await polled;

      expect(outboxEvents.scheduleRetry).toHaveBeenCalledWith(
        'event-1',
        'lease-1',
        1,
        'Kafka publish timed out after 1000ms',
        2000,
      );

      // While the abandoned send is still in flight, polls do not claim.
      outboxEvents.claimBatch.mockClear();
      await worker.poll();
      expect(outboxEvents.claimBatch).not.toHaveBeenCalled();

      resolveSend();
      await jest.advanceTimersByTimeAsync(0);
      claimReturns([]);
      await worker.poll();
      expect(outboxEvents.claimBatch).toHaveBeenCalledTimes(1);
    });

    it('logs and survives claim failures', async () => {
      outboxEvents.claimBatch.mockRejectedValueOnce(new Error('DB error'));

      await expect(worker.poll()).resolves.toBeUndefined();
      expect(mockProducer.send).not.toHaveBeenCalled();
    });

    it('should not run concurrent polls (guard against overlapping)', async () => {
      let resolveQuery!: (value: unknown) => void;
      outboxEvents.claimBatch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveQuery = resolve;
          }) as never,
      );

      const firstPoll = worker.poll();
      await worker.poll();

      expect(outboxEvents.claimBatch).toHaveBeenCalledTimes(1);

      resolveQuery([]);
      await firstPoll;
    });
  });

  describe('lifecycle', () => {
    it('should start and stop polling without errors', () => {
      worker.startPolling();
      expect(() => worker.stopPolling()).not.toThrow();
    });

    it('should not start multiple poll intervals', () => {
      worker.startPolling();
      worker.startPolling(); // second call should be a no-op
      worker.stopPolling();
    });
  });
});
