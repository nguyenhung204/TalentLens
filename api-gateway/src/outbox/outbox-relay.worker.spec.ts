import { ConfigService } from '@nestjs/config';
import { OutboxRelayWorker } from './outbox-relay.worker';
import { PoolClient } from 'pg';
import { Producer } from 'kafkajs';
import { OutboxEvent } from './interfaces';
import { DatabaseService } from '../database';

describe('OutboxRelayWorker', () => {
  let worker: OutboxRelayWorker;
  let mockDb: jest.Mocked<Pick<DatabaseService, 'getClient'>>;
  let mockClient: jest.Mocked<PoolClient>;
  let mockProducer: jest.Mocked<Producer>;
  let mockConfigService: jest.Mocked<ConfigService>;

  beforeEach(() => {
    mockClient = {
      query: jest.fn(),
      release: jest.fn(),
    } as unknown as jest.Mocked<PoolClient>;

    mockDb = {
      getClient: jest.fn().mockResolvedValue(mockClient),
    };

    mockProducer = {
      send: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<Producer>;

    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'OUTBOX_POLL_INTERVAL_MS') return '1000';
        if (key === 'OUTBOX_BATCH_SIZE') return '10';
        return undefined;
      }),
    } as unknown as jest.Mocked<ConfigService>;

    worker = new OutboxRelayWorker(
      mockDb as unknown as DatabaseService,
      mockProducer,
      mockConfigService,
    );
  });

  afterEach(() => {
    worker.stopPolling();
  });

  describe('poll', () => {
    it('should do nothing when no pending events exist', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: [] } as never) // SELECT
        .mockResolvedValueOnce(undefined as never); // COMMIT

      await worker.poll();

      expect(mockClient.query).toHaveBeenCalledTimes(3);
      expect(mockProducer.send).not.toHaveBeenCalled();
    });

    it('should publish events to Kafka and mark as processed', async () => {
      const event: OutboxEvent = {
        id: 'event-1',
        aggregate_type: 'profile',
        aggregate_id: 'agg-1',
        event_type: 'user.profile.changed',
        topic: 'user.profile.changed',
        payload: { userId: 'u1', action: 'created' },
        status: 'pending',
        created_at: new Date('2024-01-01T00:00:00Z'),
        processed_at: null,
        retry_count: 0,
        error_message: null,
      };

      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: [event] } as never) // SELECT ... FOR UPDATE SKIP LOCKED
        .mockResolvedValueOnce(undefined as never) // UPDATE (mark processed)
        .mockResolvedValueOnce(undefined as never); // COMMIT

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

      // Mark processed query
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'processed'"),
        ['event-1'],
      );
    });

    it('should handle Kafka publish failure with retry increment', async () => {
      const event: OutboxEvent = {
        id: 'event-2',
        aggregate_type: 'session',
        aggregate_id: 'sess-1',
        event_type: 'session.created',
        topic: 'session.created',
        payload: { sessionId: 's1' },
        status: 'pending',
        created_at: new Date('2024-01-01T00:00:00Z'),
        processed_at: null,
        retry_count: 0,
        error_message: null,
      };

      mockProducer.send.mockRejectedValueOnce(new Error('Kafka unavailable'));

      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: [event] } as never) // SELECT
        .mockResolvedValueOnce(undefined as never) // UPDATE (retry count)
        .mockResolvedValueOnce(undefined as never); // COMMIT

      await worker.poll();

      // Should update retry_count, not mark as processed
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('SET retry_count = $1, error_message = $2'),
        [1, 'Kafka unavailable', 2000, 'event-2'],
      );
    });

    it('should mark event as failed after exceeding max retries', async () => {
      const event: OutboxEvent = {
        id: 'event-3',
        aggregate_type: 'cv_document',
        aggregate_id: 'cv-1',
        event_type: 'cv.uploaded',
        topic: 'cv.uploaded',
        payload: { fileId: 'f1' },
        status: 'pending',
        created_at: new Date('2024-01-01T00:00:00Z'),
        processed_at: null,
        retry_count: 4, // Already at 4, next failure = 5 which is max
        error_message: 'previous error',
      };

      mockProducer.send.mockRejectedValueOnce(
        new Error('Kafka still unavailable'),
      );

      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: [event] } as never) // SELECT
        .mockResolvedValueOnce(undefined as never) // UPDATE (mark failed)
        .mockResolvedValueOnce(undefined as never); // COMMIT

      await worker.poll();

      // Should mark as failed
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        [5, 'Kafka still unavailable', 'event-3'],
      );
    });

    it('should retain session.created after max retries for workflow recovery', async () => {
      const event: OutboxEvent = {
        id: 'event-session-created',
        aggregate_type: 'session',
        aggregate_id: 'sess-1',
        event_type: 'session.created',
        topic: 'session.created',
        payload: { sessionId: 'sess-1' },
        status: 'pending',
        created_at: new Date('2024-01-01T00:00:00Z'),
        processed_at: null,
        retry_count: 4,
        error_message: 'previous error',
      };

      mockProducer.send.mockRejectedValueOnce(
        new Error('Kafka still unavailable'),
      );
      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: [event] } as never) // SELECT
        .mockResolvedValueOnce(undefined as never) // UPDATE retry count
        .mockResolvedValueOnce(undefined as never); // COMMIT

      await worker.poll();

      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('SET retry_count = $1, error_message = $2'),
        [4, 'Kafka still unavailable', 300000, 'event-session-created'],
      );
      expect(mockClient.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        expect.anything(),
      );
    });

    it('should process multiple events in a single batch', async () => {
      const events: OutboxEvent[] = [
        {
          id: 'e1',
          aggregate_type: 'profile',
          aggregate_id: 'a1',
          event_type: 'user.profile.changed',
          topic: 'user.profile.changed',
          payload: { userId: 'u1' },
          status: 'pending',
          created_at: new Date('2024-01-01T00:00:00Z'),
          processed_at: null,
          retry_count: 0,
          error_message: null,
        },
        {
          id: 'e2',
          aggregate_type: 'session',
          aggregate_id: 'a2',
          event_type: 'session.created',
          topic: 'session.created',
          payload: { sessionId: 's1' },
          status: 'pending',
          created_at: new Date('2024-01-01T00:01:00Z'),
          processed_at: null,
          retry_count: 0,
          error_message: null,
        },
      ];

      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: events } as never) // SELECT
        .mockResolvedValueOnce(undefined as never) // UPDATE e1
        .mockResolvedValueOnce(undefined as never) // UPDATE e2
        .mockResolvedValueOnce(undefined as never); // COMMIT

      await worker.poll();

      expect(mockProducer.send).toHaveBeenCalledTimes(2);
    });

    it('should rollback transaction on unexpected error', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockRejectedValueOnce(new Error('DB error') as never); // SELECT fails

      await worker.poll();

      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should not run concurrent polls (guard against overlapping)', async () => {
      // Simulate a slow poll
      let resolveQuery: () => void;
      const slowPromise = new Promise<void>((resolve) => {
        resolveQuery = resolve;
      });

      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockImplementationOnce(() => slowPromise as never); // Slow SELECT

      const firstPoll = worker.poll();

      // Second poll should exit immediately since first is in progress
      await worker.poll();

      // Only one database-client acquisition should have happened.
      expect(mockDb.getClient).toHaveBeenCalledTimes(1);

      // Finish the first poll
      resolveQuery!();
      await firstPoll.catch(() => {});
    });

    it('should use the FOR UPDATE SKIP LOCKED clause', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined as never) // BEGIN
        .mockResolvedValueOnce({ rows: [] } as never) // SELECT
        .mockResolvedValueOnce(undefined as never); // COMMIT

      await worker.poll();

      const selectCall = mockClient.query.mock.calls[1];
      expect(selectCall[0]).toContain('FOR UPDATE SKIP LOCKED');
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
