import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { BullMQProducerService } from './bullmq-producer.service';
import { BullMQWorkerService } from './bullmq-worker.service';
import {
  BULLMQ_QUEUE,
  BULLMQ_DLQ,
  BULLMQ_CONFIG,
  DEFAULT_QUEUE_NAME,
  DEFAULT_DLQ_SUFFIX,
  DEFAULT_CONCURRENCY,
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_BACKOFF_DELAY,
} from './bullmq.constants';
import { BullMQModuleConfig } from './interfaces';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: BULLMQ_CONFIG,
      useFactory: (configService: ConfigService): BullMQModuleConfig => {
        const redisUrl =
          configService.get<string>('REDIS_URL') || 'redis://redis:6379';
        const queueName =
          configService.get<string>('MAIL_QUEUE_NAME') || DEFAULT_QUEUE_NAME;

        return {
          redisUrl,
          concurrency: parseInt(
            configService.get<string>('MAIL_WORKER_CONCURRENCY') ||
              configService.get<string>('BULLMQ_CONCURRENCY') ||
              String(DEFAULT_CONCURRENCY),
            10,
          ),
          maxRetries: DEFAULT_MAX_RETRIES,
          baseBackoffDelay: DEFAULT_BASE_BACKOFF_DELAY,
          rateLimit: {
            max: Number(configService.get<string>('MAIL_RATE_LIMIT_MAX')) || 2,
            duration:
              Number(
                configService.get<string>('MAIL_RATE_LIMIT_DURATION_MS'),
              ) || 1000,
          },
          queueName,
          dlqSuffix: DEFAULT_DLQ_SUFFIX,
        };
      },
      inject: [ConfigService],
    },
    {
      provide: BULLMQ_QUEUE,
      useFactory: (config: BullMQModuleConfig): Queue => {
        const url = new URL(config.redisUrl);
        return new Queue(config.queueName, {
          connection: {
            host: url.hostname,
            port: parseInt(url.port || '6379', 10),
            password: url.password || undefined,
          },
        });
      },
      inject: [BULLMQ_CONFIG],
    },
    {
      provide: BULLMQ_DLQ,
      useFactory: (config: BullMQModuleConfig): Queue => {
        const url = new URL(config.redisUrl);
        const dlqName = `${config.queueName}-${config.dlqSuffix}`;
        return new Queue(dlqName, {
          connection: {
            host: url.hostname,
            port: parseInt(url.port || '6379', 10),
            password: url.password || undefined,
          },
        });
      },
      inject: [BULLMQ_CONFIG],
    },
    BullMQProducerService,
    BullMQWorkerService,
  ],
  exports: [BullMQProducerService, BullMQWorkerService],
})
export class BullMQModule {}
