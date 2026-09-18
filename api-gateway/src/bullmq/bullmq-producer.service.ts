import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { BULLMQ_QUEUE, BULLMQ_CONFIG } from './bullmq.constants';
import { JobPriority } from './interfaces';
import type { BullMQModuleConfig, EnqueueOptions } from './interfaces';

/**
 * Service responsible for enqueuing jobs into BullMQ.
 * Supports priority levels and configurable options.
 */
@Injectable()
export class BullMQProducerService implements OnModuleDestroy {
  private readonly logger = new Logger(BullMQProducerService.name);

  constructor(
    @Inject(BULLMQ_QUEUE) private readonly queue: Queue,
    @Inject(BULLMQ_CONFIG) private readonly config: BullMQModuleConfig,
  ) {}

  /**
   * Enqueue a job for processing.
   *
   * @param name - Job type name
   * @param data - Job payload
   * @param options - Optional enqueue configuration
   */
  async enqueue<T>(
    name: string,
    data: T,
    options?: EnqueueOptions,
  ): Promise<string> {
    const priority = options?.priority ?? JobPriority.MEDIUM;

    const job = await this.queue.add(name, data, {
      priority,
      delay: options?.delay,
      jobId: options?.jobId,
      attempts: this.config.maxRetries,
      backoff: {
        type: 'exponential',
        delay: this.config.baseBackoffDelay,
      },
      removeOnComplete: true,
      removeOnFail: false,
    });

    this.logger.debug(
      `Enqueued job "${name}" with id=${job.id}, priority=${priority}`,
    );

    return job.id!;
  }

  async getCounts(): Promise<Record<string, number>> {
    return this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
  }

  async pause(): Promise<void> {
    await this.queue.pause();
  }

  async resume(): Promise<void> {
    await this.queue.resume();
  }

  async retryFailed(): Promise<void> {
    await this.queue.retryJobs({ state: 'failed' });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    this.logger.log('BullMQ queue closed');
  }
}
