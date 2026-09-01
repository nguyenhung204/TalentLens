import { Test, TestingModule } from '@nestjs/testing';
import { BullMQProducerService } from './bullmq-producer.service';
import { BULLMQ_QUEUE, BULLMQ_CONFIG } from './bullmq.constants';
import { BullMQModuleConfig, JobPriority } from './interfaces';

describe('BullMQProducerService', () => {
  let service: BullMQProducerService;
  let mockQueue: { add: jest.Mock; close: jest.Mock };

  const config: BullMQModuleConfig = {
    redisUrl: 'redis://localhost:6379',
    concurrency: 5,
    maxRetries: 5,
    baseBackoffDelay: 1000,
    queueName: 'default',
    dlqSuffix: 'dead-letter',
  };

  beforeEach(async () => {
    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-123' }),
      close: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BullMQProducerService,
        { provide: BULLMQ_QUEUE, useValue: mockQueue },
        { provide: BULLMQ_CONFIG, useValue: config },
      ],
    }).compile();

    service = module.get<BullMQProducerService>(BullMQProducerService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should enqueue a job with default priority (MEDIUM)', async () => {
    const jobId = await service.enqueue('test-job', { foo: 'bar' });

    expect(jobId).toBe('job-123');
    expect(mockQueue.add).toHaveBeenCalledWith(
      'test-job',
      { foo: 'bar' },
      expect.objectContaining({
        priority: JobPriority.MEDIUM,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: true,
        removeOnFail: false,
      }),
    );
  });

  it('should enqueue a job with HIGH priority', async () => {
    const jobId = await service.enqueue(
      'urgent-job',
      { urgent: true },
      {
        priority: JobPriority.HIGH,
      },
    );

    expect(jobId).toBe('job-123');
    expect(mockQueue.add).toHaveBeenCalledWith(
      'urgent-job',
      { urgent: true },
      expect.objectContaining({
        priority: JobPriority.HIGH,
      }),
    );
  });

  it('should enqueue a job with LOW priority', async () => {
    await service.enqueue(
      'low-priority-job',
      { data: 'low' },
      {
        priority: JobPriority.LOW,
      },
    );

    expect(mockQueue.add).toHaveBeenCalledWith(
      'low-priority-job',
      { data: 'low' },
      expect.objectContaining({
        priority: JobPriority.LOW,
      }),
    );
  });

  it('should enqueue a job with custom delay', async () => {
    await service.enqueue(
      'delayed-job',
      { data: 'delayed' },
      {
        delay: 5000,
      },
    );

    expect(mockQueue.add).toHaveBeenCalledWith(
      'delayed-job',
      { data: 'delayed' },
      expect.objectContaining({
        delay: 5000,
      }),
    );
  });

  it('should enqueue a job with custom jobId', async () => {
    await service.enqueue(
      'unique-job',
      { data: 'unique' },
      {
        jobId: 'custom-id-456',
      },
    );

    expect(mockQueue.add).toHaveBeenCalledWith(
      'unique-job',
      { data: 'unique' },
      expect.objectContaining({
        jobId: 'custom-id-456',
      }),
    );
  });

  it('should configure exponential backoff with base delay of 1000ms', async () => {
    await service.enqueue('retry-job', { data: 'will-retry' });

    expect(mockQueue.add).toHaveBeenCalledWith(
      'retry-job',
      { data: 'will-retry' },
      expect.objectContaining({
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      }),
    );
  });

  it('should close the queue on module destroy', async () => {
    await service.onModuleDestroy();
    expect(mockQueue.close).toHaveBeenCalled();
  });
});
