import {
  Injectable,
  Inject,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import * as kafkajs from 'kafkajs';
import { KAFKA_PRODUCER } from './kafka.provider';
import {
  ClaimedOutboxEvent,
  DeadLetterRepository,
  OutboxEventRepository,
  TransactionManager,
} from '../database';
import { runDetached, TimeoutError } from '../common/async-utils';
import {
  DEFAULT_PUBLISH_TIMEOUT_MS,
  errorText,
  resolveLeaseSeconds,
  sortByClaimOrder,
} from './domain/outbox-retry-policy';
import { OutboxPublisher } from './outbox-publisher';
import { OutboxSettler } from './outbox-settler';

/**
 * OutboxRelayWorker polls the outbox_events table for pending events and publishes
 * them to Kafka.
 *
 * Lease pattern (mirrors AnswerSubmissionRelayWorker): one autocommit
 * UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED) claims a batch by pushing
 * next_attempt_at forward by the lease and stamping a lease_token, so multiple
 * pods never publish the same row concurrently. Kafka is then called OUTSIDE
 * any transaction with a hard timeout, so a broker outage can no longer pin a
 * pooled connection or hold row locks. Outcomes are written back guarded by
 * the lease token; if a pod dies mid-publish the lease simply expires and
 * another pod republishes (at-least-once; consumers dedupe by event_id).
 *
 * On failure, increments retry_count and records the next eligible attempt. After MAX_RETRY_COUNT
 * failures, ordinary events are marked as 'failed'. session.created is retained
 * indefinitely because it is the durable recovery path for workflow startup.
 */
@Injectable()
export class OutboxRelayWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayWorker.name);
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  private readonly publisher: OutboxPublisher;
  private readonly settler: OutboxSettler;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly publishTimeoutMs: number;
  private readonly leaseSeconds: number;

  constructor(
    private readonly outboxEvents: OutboxEventRepository,
    deadLetters: DeadLetterRepository,
    tx: TransactionManager,
    @Inject(KAFKA_PRODUCER) kafkaProducer: kafkajs.Producer,
    private readonly configService: ConfigService,
  ) {
    this.pollIntervalMs =
      Number(this.configService.get<string>('OUTBOX_POLL_INTERVAL_MS')) || 2000;
    this.batchSize =
      Number(this.configService.get<string>('OUTBOX_BATCH_SIZE')) || 20;
    this.publishTimeoutMs =
      Number(this.configService.get<string>('OUTBOX_PUBLISH_TIMEOUT_MS')) ||
      DEFAULT_PUBLISH_TIMEOUT_MS;
    this.leaseSeconds = resolveLeaseSeconds(
      Number(this.configService.get<string>('OUTBOX_LEASE_SECONDS')),
      this.publishTimeoutMs,
    );
    this.publisher = new OutboxPublisher(kafkaProducer, this.publishTimeoutMs);
    this.settler = new OutboxSettler(
      this.outboxEvents,
      deadLetters,
      tx,
      this.logger,
    );
  }

  onModuleInit(): void {
    this.startPolling();
  }

  onModuleDestroy(): void {
    this.stopPolling();
  }

  startPolling(): void {
    if (this.pollInterval) return;
    this.logger.log(
      `Starting outbox relay worker (interval=${this.pollIntervalMs}ms, batch=${this.batchSize}, publishTimeout=${this.publishTimeoutMs}ms, lease=${this.leaseSeconds}s)`,
    );
    this.pollInterval = setInterval(() => {
      runDetached(this.logger, 'Outbox relay poll', () => this.poll());
    }, this.pollIntervalMs);
  }

  stopPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  /**
   * Claim a leased batch, publish it outside any DB transaction, then record
   * the per-event outcome.
   */
  async poll(): Promise<void> {
    if (this.isPolling) return;
    if (this.publisher.hasAbandonedPublish) {
      // Kafka is still working on a publish that already timed out. Do not
      // stack another background send on top of it; pending rows stay in the
      // table and are retried once the broker recovers.
      return;
    }
    this.isPolling = true;

    try {
      const events = await this.claimBatch();
      if (events.length === 0) return;

      this.logger.debug(`Processing ${events.length} outbox events`);
      await this.publishClaimed(events);
    } catch (error) {
      this.logger.error('Outbox relay poll failed', error);
    } finally {
      this.isPolling = false;
    }
  }

  private async claimBatch(): Promise<ClaimedOutboxEvent[]> {
    const leaseToken = randomUUID();
    const rows = await this.outboxEvents.claimBatch(
      this.batchSize,
      leaseToken,
      this.leaseSeconds,
    );
    return sortByClaimOrder(rows).map(({ due_at: _dueAt, ...event }) => event);
  }

  private async publishClaimed(events: ClaimedOutboxEvent[]): Promise<void> {
    try {
      await this.publisher.publish(events);
      await this.settler.markProcessed(events);
      return;
    } catch (error) {
      if (events.length === 1 || error instanceof TimeoutError) {
        await this.settler.failAll(events, error);
        return;
      }
      this.logger.warn(
        `Outbox batch publish failed (${errorText(error)}); isolating ${events.length} events`,
      );
    }

    // A non-timeout batch failure may be caused by one bad record (e.g. too
    // large). Retry one by one so healthy events are not held hostage, but
    // stop at the first timeout: that means the broker itself is unhealthy.
    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      try {
        await this.publisher.publish([event]);
        await this.settler.markProcessed([event]);
      } catch (error) {
        if (error instanceof TimeoutError) {
          await this.settler.failAll(events.slice(i), error);
          return;
        }
        await this.settler.failAll([event], error);
      }
    }
  }
}
