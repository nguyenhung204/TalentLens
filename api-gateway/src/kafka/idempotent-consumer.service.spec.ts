import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { IdempotentConsumerService } from './idempotent-consumer.service';
import { DatabaseService } from '../database';

describe('IdempotentConsumerService', () => {
  let service: IdempotentConsumerService;
  let mockPool: { query: jest.Mock };

  beforeEach(async () => {
    mockPool = {
      query: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdempotentConsumerService,
        { provide: DatabaseService, useValue: mockPool },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('72'),
          },
        },
      ],
    }).compile();

    service = module.get<IdempotentConsumerService>(IdempotentConsumerService);
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  describe('isAlreadyProcessed', () => {
    it('should return false for empty event_id', async () => {
      const result = await service.isAlreadyProcessed('');
      expect(result).toBe(false);
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    it('should return false when event_id is not found', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const result = await service.isAlreadyProcessed('event-123');
      expect(result).toBe(false);
      expect(mockPool.query).toHaveBeenCalledWith(
        'SELECT 1 FROM processed_events WHERE event_id = $1',
        ['event-123'],
      );
    });

    it('should return true when event_id already exists', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ '1': 1 }] });

      const result = await service.isAlreadyProcessed('event-123');
      expect(result).toBe(true);
    });
  });

  describe('markAsProcessed', () => {
    it('should not query for empty event_id', async () => {
      await service.markAsProcessed('', 'some.topic');
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    it('should insert event_id into processed_events table', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      await service.markAsProcessed('event-456', 'cv.processed');

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO processed_events'),
        ['event-456', 'cv.processed'],
      );
    });

    it('should use ON CONFLICT DO NOTHING for safety', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 0 });

      await service.markAsProcessed('event-456', 'cv.processed');

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('ON CONFLICT (event_id) DO NOTHING'),
        expect.any(Array),
      );
    });
  });

  describe('moveToDeadLetter', () => {
    it('persists a poison message idempotently', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      await service.moveToDeadLetter({
        eventId: 'event-poison',
        topic: 'cv.processed',
        payload: { fileId: 'file-1' },
        errorMessage: 'invalid payload',
        retryCount: 3,
      });

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO event_dead_letters'),
        [
          'api-gateway.kafka-consumer',
          'event-poison',
          'cv.processed',
          '{"fileId":"file-1"}',
          'invalid payload',
          3,
        ],
      );
    });
  });
});
