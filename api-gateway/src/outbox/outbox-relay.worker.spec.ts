import { ConfigService } from '@nestjs/config';
import { OutboxRelayWorker } from './outbox-relay.worker';
import { PoolClient } from 'pg';
import { Producer } from 'kafkajs';
import { OutboxEvent } from './interfaces';
import { DatabaseService } from '../database';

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
  let mockDb: jest.Mocked<Pick<DatabaseService, 'getClient' | 'query'>>;
  let mockClient: jest.Mocked<PoolClient>;
  let mockProducer: jest.Mocked<Producer>;
  let config: Record<string, string>;

  const buildWorker = () =>
    new OutboxRelayWorker(mockDb as unknown as DatabaseService, mockProducer, {
      get: jest.fn((key: string) => config[key]),
    } as unknown as ConfigService);

  beforeEach(() => {
    mockClient = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
      release: jest.fn(),
    } as unknown as jest.Mocked<PoolClient>;

    mockDb = {
      getClient: jest.fn().mockResolvedValue(mockClient),
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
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
    mockDb.query.mockResolvedValueOnce({
      rows,
      rowCount: rows.length,
    } as never);

  describe('poll', () => {
    it('claims with a lease in one statement and never opens a transaction', async () => {
      claimReturns([]);

      await worker.poll();

      expect(mockDb.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockDb.query.mock.calls[0];
      expect(sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(sql).toContain('SET lease_token = $2');
      expect(params?.[0]).toBe(10);
      expect(mockDb.getClient).not.toHaveBeenCalled();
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
      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'processed'"),
        [['event-1'], 'lease-1'],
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

      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('SET retry_count = $1, error_message = $2'),
        [1, 'Kafka unavailable', 2000, 'event-2', 'lease-1'],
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

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        [5, 'Kafka still unavailable', 'event-3', 'lease-1'],
      );
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO event_dead_letters'),
        expect.any(Array),
      );
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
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

      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('SET retry_count = $1, error_message = $2'),
        [
          4,
          'Kafka still unavailable',
          300000,
          'event-session-created',
          'lease-1',
        ],
      );
      expect(mockClient.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        expect.anything(),
      );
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
      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'processed'"),
        [['e1', 'e3', 'e2'], 'lease-1'],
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
      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'processed'"),
        [['good'], 'lease-1'],
      );
      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('SET retry_count = $1'),
        [1, 'MESSAGE_TOO_LARGE', 2000, 'bad', 'lease-1'],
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

      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('SET retry_count = $1'),
        [1, 'Kafka publish timed out after 1000ms', 2000, 'event-1', 'lease-1'],
      );

      // While the abandoned send is still in flight, polls do not claim.
      mockDb.query.mockClear();
      await worker.poll();
      expect(mockDb.query).not.toHaveBeenCalled();

      resolveSend();
      await jest.advanceTimersByTimeAsync(0);
      claimReturns([]);
      await worker.poll();
      expect(mockDb.query).toHaveBeenCalledTimes(1);
    });

    it('logs and survives claim failures', async () => {
      mockDb.query.mockRejectedValueOnce(new Error('DB error'));

      await expect(worker.poll()).resolves.toBeUndefined();
      expect(mockProducer.send).not.toHaveBeenCalled();
    });

    it('should not run concurrent polls (guard against overlapping)', async () => {
      let resolveQuery!: (value: unknown) => void;
      mockDb.query.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveQuery = resolve;
          }) as never,
      );

      const firstPoll = worker.poll();
      await worker.poll();

      expect(mockDb.query).toHaveBeenCalledTimes(1);

      resolveQuery({ rows: [] });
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
