import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BullMQWorkerService } from './bullmq-worker.service';
import { BULLMQ_CONFIG, BULLMQ_DLQ } from './bullmq.constants';
import { BullMQModuleConfig, JobHandler } from './interfaces';

// Mock bullmq module
jest.mock('bullmq', () => {
  const actualBullmq = jest.requireActual('bullmq');
  return {
    ...actualBullmq,
    Worker: jest.fn().mockImplementation(() => ({
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
    })),
  };
});

describe('BullMQWorkerService', () => {
  let service: BullMQWorkerService;
  let mockDlqQueue: { add: jest.Mock; close: jest.Mock };
  let mockConfigService: { get: jest.Mock };

  const config: BullMQModuleConfig = {
    redisUrl: 'redis://localhost:6379',
    concurrency: 5,
    maxRetries: 5,
    baseBackoffDelay: 1000,
    queueName: 'default',
    dlqSuffix: 'dead-letter',
  };

  beforeEach(async () => {
    mockDlqQueue = {
      add: jest.fn().mockResolvedValue({ id: 'dlq-job-1' }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    mockConfigService = {
      get: jest.fn().mockReturnValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BullMQWorkerService,
        { provide: BULLMQ_CONFIG, useValue: config },
        { provide: BULLMQ_DLQ, useValue: mockDlqQueue },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<BullMQWorkerService>(BullMQWorkerService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should register a job handler', () => {
    const handler: JobHandler = {
      jobName: 'test-job',
      handle: jest.fn().mockResolvedValue(undefined),
    };

    service.registerHandler(handler);

    // Verify handler is registered by checking internal state
    expect(service['handlers'].has('test-job')).toBe(true);
  });

  it('should register multiple handlers for different job types', () => {
    const handler1: JobHandler = {
      jobName: 'email-notification',
      handle: jest.fn(),
    };
    const handler2: JobHandler = {
      jobName: 'audit-log',
      handle: jest.fn(),
    };

    service.registerHandler(handler1);
    service.registerHandler(handler2);

    expect(service['handlers'].size).toBe(2);
    expect(service['handlers'].has('email-notification')).toBe(true);
    expect(service['handlers'].has('audit-log')).toBe(true);
  });

  it('should throw error when processing job with no registered handler', async () => {
    const mockJob = {
      name: 'unknown-job',
      id: 'job-1',
      data: { test: true },
    };

    await expect(service['processJob'](mockJob as any)).rejects.toThrow(
      'No handler registered for job type: "unknown-job"',
    );
  });

  it('should process a job using the registered handler', async () => {
    const handleFn = jest.fn().mockResolvedValue(undefined);
    const handler: JobHandler = {
      jobName: 'test-job',
      handle: handleFn,
    };

    service.registerHandler(handler);

    const mockJob = {
      name: 'test-job',
      id: 'job-1',
      data: { payload: 'test-data' },
    };

    await service['processJob'](mockJob as any);

    expect(handleFn).toHaveBeenCalledWith({ payload: 'test-data' });
  });

  it('should move a job to DLQ with correct metadata', async () => {
    const mockJob = {
      name: 'failed-job',
      id: 'job-99',
      data: { original: 'data' },
      attemptsMade: 5,
    };
    const error = new Error('Processing failed permanently');

    await service['moveToDLQ'](mockJob as any, error);

    expect(mockDlqQueue.add).toHaveBeenCalledWith(
      'failed-job',
      expect.objectContaining({
        originalJobId: 'job-99',
        originalData: { original: 'data' },
        failedReason: 'Processing failed permanently',
        attemptsMade: 5,
      }),
      expect.objectContaining({
        attempts: 0,
        removeOnComplete: false,
      }),
    );
  });

  it('should close worker and DLQ queue on module destroy', async () => {
    mockConfigService.get.mockReturnValue('true');
    service.onApplicationBootstrap();

    await service.onModuleDestroy();
    expect(mockDlqQueue.close).toHaveBeenCalled();
  });
});
