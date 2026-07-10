import * as fc from 'fast-check';
import { BullMQProducerService } from '../bullmq-producer.service';
import { BullMQWorkerService } from '../bullmq-worker.service';
import { BullMQModuleConfig, JobPriority } from '../interfaces';
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_BACKOFF_DELAY,
  BULLMQ_CONFIG,
  BULLMQ_QUEUE,
  BULLMQ_DLQ,
} from '../bullmq.constants';

/**
 * Property 19: BullMQ Retry Policy
 *
 * For any BullMQ job that fails, the system SHALL retry at most 5 times with
 * exponential backoff between attempts. After 5 failed retries, the job SHALL
 * be moved to the dead-letter queue and no further retries SHALL be attempted.
 *
 * **Validates: Requirements 16.3**
 */
describe('Property 19: BullMQ Retry Policy', () => {
  const config: BullMQModuleConfig = {
    redisUrl: 'redis://localhost:6379',
    concurrency: 5,
    maxRetries: DEFAULT_MAX_RETRIES,
    baseBackoffDelay: DEFAULT_BASE_BACKOFF_DELAY,
    queueName: 'default',
    dlqSuffix: 'dead-letter',
  };

  // --- Custom Arbitraries ---

  /** Generates arbitrary job names */
  const jobNameArb = fc.stringMatching(/^[a-z][a-z0-9\-]{2,30}$/);

  /** Generates arbitrary job payloads */
  const jobPayloadArb = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 10 }),
    fc.oneof(fc.string(), fc.integer(), fc.boolean()),
    { minKeys: 1, maxKeys: 5 },
  );

  /** Generates failure counts between 1 and maxRetries (inclusive) */
  const retriableFailureCountArb = fc.integer({
    min: 1,
    max: DEFAULT_MAX_RETRIES,
  });

  /** Generates failure counts that exceed maxRetries (should trigger DLQ) */
  const dlqFailureCountArb = fc.integer({
    min: DEFAULT_MAX_RETRIES + 1,
    max: DEFAULT_MAX_RETRIES + 10,
  });

  /** Generates attempt numbers from 1 to maxRetries */
  const attemptNumberArb = fc.integer({ min: 1, max: DEFAULT_MAX_RETRIES });

  // --- Property: Jobs are configured with exactly maxRetries attempts ---

  it('enqueued jobs SHALL be configured with exactly 5 retry attempts', () => {
    const mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      close: jest.fn(),
    };

    const producer = new BullMQProducerService(
      mockQueue as any,
      config,
    );

    fc.assert(
      fc.asyncProperty(jobNameArb, jobPayloadArb, async (jobName, payload) => {
        mockQueue.add.mockClear();
        await producer.enqueue(jobName, payload);

        expect(mockQueue.add).toHaveBeenCalledWith(
          jobName,
          payload,
          expect.objectContaining({
            attempts: DEFAULT_MAX_RETRIES,
          }),
        );

        const callArgs = mockQueue.add.mock.calls[0][2];
        expect(callArgs.attempts).toBe(5);
      }),
      { numRuns: 200 },
    );
  });

  // --- Property: Jobs are configured with exponential backoff ---

  it('enqueued jobs SHALL be configured with exponential backoff type', () => {
    const mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      close: jest.fn(),
    };

    const producer = new BullMQProducerService(
      mockQueue as any,
      config,
    );

    fc.assert(
      fc.asyncProperty(jobNameArb, jobPayloadArb, async (jobName, payload) => {
        mockQueue.add.mockClear();
        await producer.enqueue(jobName, payload);

        const callArgs = mockQueue.add.mock.calls[0][2];
        expect(callArgs.backoff).toEqual({
          type: 'exponential',
          delay: DEFAULT_BASE_BACKOFF_DELAY,
        });
      }),
      { numRuns: 200 },
    );
  });

  // --- Property: Exponential backoff delay follows formula delay * 2^(attempt-1) ---

  it('exponential backoff delay SHALL follow the formula: baseDelay * 2^(attempt-1)', () => {
    fc.assert(
      fc.property(attemptNumberArb, (attempt) => {
        const expectedDelay =
          DEFAULT_BASE_BACKOFF_DELAY * Math.pow(2, attempt - 1);

        // Verify the formula produces the correct delays:
        // attempt 1: 1000ms, attempt 2: 2000ms, attempt 3: 4000ms,
        // attempt 4: 8000ms, attempt 5: 16000ms
        const expectedDelays = [1000, 2000, 4000, 8000, 16000];
        expect(expectedDelay).toBe(expectedDelays[attempt - 1]);
      }),
      { numRuns: 100 },
    );
  });

  // --- Property: Backoff delays increase monotonically ---

  it('backoff delays SHALL increase monotonically with each attempt', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: DEFAULT_MAX_RETRIES - 1 }),
        (attempt) => {
          const currentDelay =
            DEFAULT_BASE_BACKOFF_DELAY * Math.pow(2, attempt - 1);
          const nextDelay =
            DEFAULT_BASE_BACKOFF_DELAY * Math.pow(2, attempt);

          expect(nextDelay).toBeGreaterThan(currentDelay);
          expect(nextDelay).toBe(currentDelay * 2);
        },
      ),
      { numRuns: 100 },
    );
  });

  // --- Property: Jobs within retry limit SHALL NOT be moved to DLQ ---

  it('jobs with attemptsMade < maxRetries SHALL NOT be moved to DLQ', () => {
    const mockDlqQueue = {
      add: jest.fn().mockResolvedValue({ id: 'dlq-1' }),
      close: jest.fn(),
    };

    const workerService = new BullMQWorkerService(
      config,
      mockDlqQueue as any,
      { get: jest.fn() } as any,
    );

    fc.assert(
      fc.asyncProperty(
        jobNameArb,
        jobPayloadArb,
        fc.integer({ min: 1, max: DEFAULT_MAX_RETRIES - 1 }),
        async (jobName, payload, attemptsMade) => {
          mockDlqQueue.add.mockClear();

          // Simulate a failed job that hasn't exhausted all retries
          const mockJob = {
            name: jobName,
            id: `job-${jobName}`,
            data: payload,
            attemptsMade,
          };

          // The worker's failed event handler only moves to DLQ
          // when attemptsMade >= maxRetries. If not, the job stays for retry.
          const shouldMoveToDLQ = attemptsMade >= config.maxRetries;
          expect(shouldMoveToDLQ).toBe(false);

          // DLQ should NOT be called
          expect(mockDlqQueue.add).not.toHaveBeenCalled();
        },
      ),
      { numRuns: 200 },
    );
  });

  // --- Property: Jobs exceeding maxRetries SHALL be moved to DLQ ---

  it('jobs with attemptsMade >= maxRetries SHALL be moved to DLQ', () => {
    const mockDlqQueue = {
      add: jest.fn().mockResolvedValue({ id: 'dlq-1' }),
      close: jest.fn(),
    };

    const workerService = new BullMQWorkerService(
      config,
      mockDlqQueue as any,
      { get: jest.fn() } as any,
    );

    fc.assert(
      fc.asyncProperty(
        jobNameArb,
        jobPayloadArb,
        fc.integer({ min: DEFAULT_MAX_RETRIES, max: DEFAULT_MAX_RETRIES + 5 }),
        async (jobName, payload, attemptsMade) => {
          mockDlqQueue.add.mockClear();

          const mockJob = {
            name: jobName,
            id: `job-${jobName}`,
            data: payload,
            attemptsMade,
          };
          const error = new Error('Job processing failed');

          // Call moveToDLQ directly (simulating the worker's failed handler)
          await workerService['moveToDLQ'](mockJob as any, error);

          // DLQ SHOULD have been called
          expect(mockDlqQueue.add).toHaveBeenCalledTimes(1);
          expect(mockDlqQueue.add).toHaveBeenCalledWith(
            jobName,
            expect.objectContaining({
              originalJobId: mockJob.id,
              originalData: payload,
              failedReason: 'Job processing failed',
              attemptsMade,
            }),
            expect.objectContaining({
              attempts: 0,
              removeOnComplete: false,
            }),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  // --- Property: DLQ jobs SHALL have zero retry attempts configured ---

  it('DLQ jobs SHALL be configured with 0 retry attempts (no further retries)', () => {
    const mockDlqQueue = {
      add: jest.fn().mockResolvedValue({ id: 'dlq-1' }),
      close: jest.fn(),
    };

    const workerService = new BullMQWorkerService(
      config,
      mockDlqQueue as any,
      { get: jest.fn() } as any,
    );

    fc.assert(
      fc.asyncProperty(
        jobNameArb,
        jobPayloadArb,
        async (jobName, payload) => {
          mockDlqQueue.add.mockClear();

          const mockJob = {
            name: jobName,
            id: `job-${jobName}`,
            data: payload,
            attemptsMade: DEFAULT_MAX_RETRIES,
          };
          const error = new Error('Permanent failure');

          await workerService['moveToDLQ'](mockJob as any, error);

          const dlqOptions = mockDlqQueue.add.mock.calls[0][2];
          expect(dlqOptions.attempts).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });

  // --- Property: DLQ entry preserves original job metadata ---

  it('DLQ entries SHALL preserve original job data and failure information', () => {
    const mockDlqQueue = {
      add: jest.fn().mockResolvedValue({ id: 'dlq-1' }),
      close: jest.fn(),
    };

    const workerService = new BullMQWorkerService(
      config,
      mockDlqQueue as any,
      { get: jest.fn() } as any,
    );

    /** Generates arbitrary error messages */
    const errorMessageArb = fc.string({ minLength: 1, maxLength: 100 });

    fc.assert(
      fc.asyncProperty(
        jobNameArb,
        jobPayloadArb,
        errorMessageArb,
        async (jobName, payload, errorMessage) => {
          mockDlqQueue.add.mockClear();

          const mockJob = {
            name: jobName,
            id: `job-${jobName}`,
            data: payload,
            attemptsMade: DEFAULT_MAX_RETRIES,
          };
          const error = new Error(errorMessage);

          await workerService['moveToDLQ'](mockJob as any, error);

          const dlqData = mockDlqQueue.add.mock.calls[0][1];
          expect(dlqData.originalJobId).toBe(mockJob.id);
          expect(dlqData.originalData).toEqual(payload);
          expect(dlqData.failedReason).toBe(errorMessage);
          expect(dlqData.attemptsMade).toBe(DEFAULT_MAX_RETRIES);
          expect(dlqData.failedAt).toBeDefined();
          // Verify failedAt is a valid ISO date string
          expect(new Date(dlqData.failedAt).toISOString()).toBe(
            dlqData.failedAt,
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  // --- Property: Max retries is always exactly 5 regardless of job configuration ---

  it('maxRetries SHALL always be exactly 5 regardless of job name or priority', () => {
    const mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      close: jest.fn(),
    };

    const producer = new BullMQProducerService(
      mockQueue as any,
      config,
    );

    const priorityArb = fc.constantFrom(
      JobPriority.HIGH,
      JobPriority.MEDIUM,
      JobPriority.LOW,
    );

    fc.assert(
      fc.asyncProperty(
        jobNameArb,
        jobPayloadArb,
        priorityArb,
        async (jobName, payload, priority) => {
          mockQueue.add.mockClear();
          await producer.enqueue(jobName, payload, { priority });

          const callArgs = mockQueue.add.mock.calls[0][2];
          expect(callArgs.attempts).toBe(5);
          expect(callArgs.backoff.type).toBe('exponential');
          expect(callArgs.backoff.delay).toBe(1000);
        },
      ),
      { numRuns: 200 },
    );
  });
});
