import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  AI_SERVICE_PROCESSED_EVENTS_TTL_HOURS,
  IdempotentConsumerService,
} from './idempotent-consumer.service';
import { DeadLetterRepository, ProcessedEventRepository } from '../database';

describe('IdempotentConsumerService', () => {
  let service: IdempotentConsumerService;
  let processed: {
    exists: jest.Mock;
    markProcessed: jest.Mock;
    deleteExpired: jest.Mock;
  };
  let deadLetters: { upsertConsumerFailure: jest.Mock };

  beforeEach(async () => {
    processed = {
      exists: jest.fn(),
      markProcessed: jest.fn().mockResolvedValue(undefined),
      deleteExpired: jest.fn(),
    };
    deadLetters = {
      upsertConsumerFailure: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdempotentConsumerService,
        { provide: ProcessedEventRepository, useValue: processed },
        { provide: DeadLetterRepository, useValue: deadLetters },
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
      expect(processed.exists).not.toHaveBeenCalled();
    });

    it('should return false when event_id is not found', async () => {
      processed.exists.mockResolvedValueOnce(false);

      const result = await service.isAlreadyProcessed('event-123');
      expect(result).toBe(false);
      expect(processed.exists).toHaveBeenCalledWith('event-123');
    });

    it('should return true when event_id already exists', async () => {
      processed.exists.mockResolvedValueOnce(true);

      const result = await service.isAlreadyProcessed('event-123');
      expect(result).toBe(true);
    });
  });

  describe('markAsProcessed', () => {
    it('should not write for empty event_id', async () => {
      await service.markAsProcessed('', 'some.topic');
      expect(processed.markProcessed).not.toHaveBeenCalled();
    });

    it('should record the event_id in the processed ledger', async () => {
      await service.markAsProcessed('event-456', 'cv.processed');

      expect(processed.markProcessed).toHaveBeenCalledWith(
        'event-456',
        'cv.processed',
      );
    });
  });

  describe('cleanupOldEvents', () => {
    const runCleanup = (svc: IdempotentConsumerService) =>
      (
        svc as unknown as { cleanupOldEvents(): Promise<void> }
      ).cleanupOldEvents();

    it('keeps ai-service rows for its 7-day retention, not the gateway 72h TTL', async () => {
      processed.deleteExpired.mockResolvedValueOnce(3);

      await runCleanup(service);

      expect(processed.deleteExpired).toHaveBeenCalledTimes(1);
      expect(processed.deleteExpired).toHaveBeenCalledWith(
        72,
        AI_SERVICE_PROCESSED_EVENTS_TTL_HOURS,
        'ai-service:%',
      );
      expect(AI_SERVICE_PROCESSED_EVENTS_TTL_HOURS).toBe(168);
    });

    it('never cuts ai-service rows below a longer configured gateway TTL', async () => {
      const module = await Test.createTestingModule({
        providers: [
          IdempotentConsumerService,
          { provide: ProcessedEventRepository, useValue: processed },
          { provide: DeadLetterRepository, useValue: deadLetters },
          {
            provide: ConfigService,
            useValue: { get: jest.fn().mockReturnValue('240') },
          },
        ],
      }).compile();
      const longTtl = module.get(IdempotentConsumerService);
      processed.deleteExpired.mockResolvedValueOnce(0);

      try {
        await runCleanup(longTtl);
      } finally {
        longTtl.onModuleDestroy();
      }

      const params = processed.deleteExpired.mock.calls[0] as unknown[];
      expect(params.slice(0, 2)).toEqual([240, 240]);
    });

    it('logs and swallows a cleanup failure', async () => {
      processed.deleteExpired.mockRejectedValueOnce(new Error('db down'));

      await expect(runCleanup(service)).resolves.toBeUndefined();
    });
  });

  describe('moveToDeadLetter', () => {
    it('parks a poison message through the dead-letter repository', async () => {
      await service.moveToDeadLetter({
        eventId: 'event-poison',
        topic: 'cv.processed',
        payload: { fileId: 'file-1' },
        errorMessage: 'invalid payload',
        retryCount: 3,
      });

      expect(deadLetters.upsertConsumerFailure).toHaveBeenCalledWith({
        source: 'api-gateway.kafka-consumer',
        eventId: 'event-poison',
        topic: 'cv.processed',
        payloadJson: '{"fileId":"file-1"}',
        errorMessage: 'invalid payload',
        retryCount: 3,
      });
    });
  });
});
