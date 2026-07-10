import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AudioAssembledConsumer } from './audio-assembled.consumer';
import { IdempotentConsumerService } from '../kafka';
import { PG_POOL } from './pg.provider';

// Mock kafkajs to prevent real connections
jest.mock('kafkajs', () => {
  const mockConsumer = {
    connect: jest.fn().mockResolvedValue(undefined),
    subscribe: jest.fn().mockResolvedValue(undefined),
    run: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn().mockResolvedValue(undefined),
  };
  return {
    Kafka: jest.fn().mockImplementation(() => ({
      consumer: jest.fn().mockReturnValue(mockConsumer),
    })),
  };
});

describe('AudioAssembledConsumer', () => {
  let consumer: AudioAssembledConsumer;
  let mockPool: { query: jest.Mock };
  let mockIdempotentService: {
    isAlreadyProcessed: jest.Mock;
    markAsProcessed: jest.Mock;
  };

  beforeEach(async () => {
    mockPool = {
      query: jest.fn(),
    };

    mockIdempotentService = {
      isAlreadyProcessed: jest.fn().mockResolvedValue(false),
      markAsProcessed: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AudioAssembledConsumer,
        { provide: PG_POOL, useValue: mockPool },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('localhost:9092'),
          },
        },
        {
          provide: IdempotentConsumerService,
          useValue: mockIdempotentService,
        },
      ],
    }).compile();

    consumer = module.get<AudioAssembledConsumer>(AudioAssembledConsumer);
  });

  describe('handleMessage (via private method access)', () => {
    const createPayload = (value: object | null, key?: string) => ({
      topic: 'audio.assembled',
      partition: 0,
      message: {
        key: key ? Buffer.from(key) : null,
        value: value ? Buffer.from(JSON.stringify(value)) : null,
        timestamp: '1234567890',
        attributes: 0,
        offset: '0',
        size: 0,
        headers: {},
      },
      heartbeat: jest.fn(),
      pause: jest.fn(),
    });

    it('should skip empty messages', async () => {
      const payload = createPayload(null);
      await (consumer as any).handleMessage(payload);
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    it('should skip duplicate events (idempotent check)', async () => {
      mockIdempotentService.isAlreadyProcessed.mockResolvedValueOnce(true);

      const event = {
        event_id: 'evt-123',
        sessionId: 'session-1',
        questionId: 'qa-1',
        minioPath: 's3://bucket/audio/file.wav',
        durationMs: 5000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockIdempotentService.isAlreadyProcessed).toHaveBeenCalledWith(
        'evt-123',
      );
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    it('should update interview_qa with audio path on valid event', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      const event = {
        event_id: 'evt-456',
        sessionId: 'session-1',
        questionId: 'qa-1',
        minioPath: 's3://bucket/users/u1/audio/session-1/qa-1.wav',
        durationMs: 8000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE interview_qa'),
        [event.minioPath, event.sessionId, event.questionId],
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-456',
        'audio.assembled',
      );
    });

    it('should fallback to question_index update when UUID match fails', async () => {
      // First query (by id) returns 0 rows
      mockPool.query.mockResolvedValueOnce({ rowCount: 0 });
      // Second query (by question_index) succeeds
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      const event = {
        event_id: 'evt-789',
        sessionId: 'session-2',
        questionId: '3', // numeric string = question_index
        minioPath: 's3://bucket/audio/answer.wav',
        durationMs: 12000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledTimes(2);
      expect(mockPool.query).toHaveBeenLastCalledWith(
        expect.stringContaining('question_index'),
        [event.minioPath, event.sessionId, 3],
      );
    });

    it('should skip events missing required fields', async () => {
      const event = {
        event_id: 'evt-bad',
        sessionId: 'session-1',
        // missing questionId and minioPath
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).not.toHaveBeenCalled();
      expect(mockIdempotentService.markAsProcessed).not.toHaveBeenCalled();
    });

    it('should use message key as event_id fallback', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      const event = {
        // no event_id field
        sessionId: 'session-1',
        questionId: 'qa-1',
        minioPath: 's3://bucket/audio/file.wav',
        durationMs: 5000,
      };

      const payload = createPayload(event, 'msg-key-123');
      await (consumer as any).handleMessage(payload);

      expect(mockIdempotentService.isAlreadyProcessed).toHaveBeenCalledWith(
        'msg-key-123',
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'msg-key-123',
        'audio.assembled',
      );
    });
  });
});
