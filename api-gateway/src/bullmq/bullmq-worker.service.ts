import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Worker, Job, Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { BULLMQ_CONFIG, BULLMQ_DLQ } from './bullmq.constants';
import type { BullMQModuleConfig, JobHandler } from './interfaces';

/**
 * Service responsible for processing BullMQ jobs.
 * Handles job execution, retry logic (via BullMQ config), and dead-letter queue routing.
 */
@Injectable()
export class BullMQWorkerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(BullMQWorkerService.name);
  private worker: Worker | null = null;
  private readonly handlers = new Map<string, JobHandler>();

  constructor(
    @Inject(BULLMQ_CONFIG) private readonly config: BullMQModuleConfig,
    @Inject(BULLMQ_DLQ) private readonly dlqQueue: Queue,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Register a job handler for a specific job name.
   */
  registerHandler(handler: JobHandler): void {
    this.handlers.set(handler.jobName, handler);
    this.logger.log(`Registered handler for job: "${handler.jobName}"`);
  }

  onApplicationBootstrap(): void {
    if (
      this.configService.get<string>('MAIL_WORKER_PROCESS', 'false') !== 'true'
    ) {
      this.logger.log('BullMQ worker disabled for this process');
      return;
    }
    this.startWorker();
  }

  private startWorker(): void {
    const redisUrl = this.config.redisUrl;
    const url = new URL(redisUrl);

    this.worker = new Worker(
      this.config.queueName,
      async (job: Job) => {
        await this.processJob(job);
      },
      {
        connection: {
          host: url.hostname,
          port: parseInt(url.port || '6379', 10),
          password: url.password || undefined,
        },
        concurrency: this.config.concurrency,
        limiter: this.config.rateLimit,
      },
    );

    this.worker.on('completed', (job: Job) => {
      this.logger.debug(`Job "${job.name}" (id=${job.id}) completed`);
    });

    this.worker.on('failed', (job: Job | undefined, err: Error) => {
      if (job) {
        this.logger.warn(
          `Job "${job.name}" (id=${job.id}) failed attempt ${job.attemptsMade}/${this.config.maxRetries}: ${err.message}`,
        );

        // Move to DLQ after all retries exhausted
        if (job.attemptsMade >= this.config.maxRetries) {
          this.moveToDLQ(job, err).catch((dlqErr) => {
            this.logger.error(
              `Failed to move job ${job.id} to DLQ: ${dlqErr.message}`,
            );
          });
        }
      }
    });

    this.worker.on('error', (err: Error) => {
      this.logger.error(`Worker error: ${err.message}`);
    });

    this.logger.log(
      `BullMQ worker started (queue="${this.config.queueName}", concurrency=${this.config.concurrency})`,
    );
  }

  private async processJob(job: Job): Promise<void> {
    const handler = this.handlers.get(job.name);

    if (!handler) {
      throw new Error(`No handler registered for job type: "${job.name}"`);
    }

    await handler.handle(job.data);
  }

  /**
   * Move a failed job to the dead-letter queue for manual investigation.
   */
  private async moveToDLQ(job: Job, error: Error): Promise<void> {
    await this.dlqQueue.add(
      job.name,
      {
        originalJobId: job.id,
        originalData: job.data,
        failedReason: error.message,
        attemptsMade: job.attemptsMade,
        failedAt: new Date().toISOString(),
      },
      {
        // DLQ jobs don't retry
        attempts: 0,
        removeOnComplete: false,
      },
    );

    this.logger.warn(
      `Job "${job.name}" (id=${job.id}) moved to dead-letter queue after ${job.attemptsMade} failed attempts`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
      this.logger.log('BullMQ worker closed');
    }
    await this.dlqQueue.close();
    this.logger.log('BullMQ DLQ queue closed');
  }
}
