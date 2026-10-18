import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Admin, Kafka } from 'kafkajs';
import { withTimeout } from '../common/async-utils';

export const KAFKA_LAG_CACHE_MS = 10_000;
export const KAFKA_LAG_TIMEOUT_MS = 3_000;

export interface ConsumerGroupLag {
  groupId: string;
  totalLag: number;
  topics: Array<{ topic: string; lag: number }>;
}

export interface KafkaLagSnapshot {
  available: boolean;
  error?: string;
  groups: ConsumerGroupLag[];
  collectedAt: string;
}

type PartitionOffsets = Array<{ partition: number; high: string; low: string }>;

/**
 * Lag of one partition. A group that never committed (`-1`) owes the whole
 * retained range; never negative (a compacted / truncated topic can report a
 * committed offset above `high` briefly).
 */
export function partitionLag(
  committed: string,
  high: string,
  low: string,
): number {
  const h = Number(high);
  const c = Number(committed);
  const base = c >= 0 ? c : Number(low);
  return Number.isFinite(h) && Number.isFinite(base)
    ? Math.max(0, h - base)
    : 0;
}

/**
 * Consumer-group lag for the admin status page. One short-lived admin client
 * per refresh, a hard timeout, and a 10 s cache so a dashboard auto-refresh
 * (and several open tabs) never hammer the broker.
 */
@Injectable()
export class KafkaLagService {
  private readonly logger = new Logger(KafkaLagService.name);
  private cache: { at: number; value: KafkaLagSnapshot } | null = null;
  private inFlight: Promise<KafkaLagSnapshot> | null = null;

  constructor(private readonly config: ConfigService) {}

  async snapshot(now = Date.now()): Promise<KafkaLagSnapshot> {
    if (this.cache && now - this.cache.at < KAFKA_LAG_CACHE_MS) {
      return this.cache.value;
    }
    if (!this.inFlight) {
      this.inFlight = this.collectSafely().finally(() => {
        this.inFlight = null;
      });
    }
    const value = await this.inFlight;
    this.cache = { at: Date.now(), value };
    return value;
  }

  protected createAdmin(): Admin {
    return new Kafka({
      clientId: 'api-gateway-admin-ops',
      brokers: (this.config.get<string>('KAFKA_BROKERS') ?? 'kafka:9092')
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean),
      connectionTimeout: 1000,
      requestTimeout: 2000,
      retry: { retries: 0 },
    }).admin();
  }

  private async collectSafely(): Promise<KafkaLagSnapshot> {
    const admin = this.createAdmin();
    try {
      const groups = await withTimeout(
        this.collect(admin),
        KAFKA_LAG_TIMEOUT_MS,
        'Kafka lag',
      );
      return { available: true, groups, collectedAt: new Date().toISOString() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Kafka lag unavailable: ${message}`);
      return {
        available: false,
        error: message,
        groups: [],
        collectedAt: new Date().toISOString(),
      };
    } finally {
      await admin.disconnect().catch(() => undefined);
    }
  }

  private async collect(admin: Admin): Promise<ConsumerGroupLag[]> {
    await admin.connect();
    const { groups } = await admin.listGroups();
    const consumerGroups = groups
      .filter((g) => !g.protocolType || g.protocolType === 'consumer')
      .map((g) => g.groupId)
      .sort();
    const topicOffsets = new Map<string, Promise<PartitionOffsets>>();
    const highOf = (topic: string) => {
      let pending = topicOffsets.get(topic);
      if (!pending) {
        pending = admin.fetchTopicOffsets(topic);
        topicOffsets.set(topic, pending);
      }
      return pending;
    };

    const result: ConsumerGroupLag[] = [];
    for (const groupId of consumerGroups) {
      const committed = await admin.fetchOffsets({ groupId });
      const topics: Array<{ topic: string; lag: number }> = [];
      for (const entry of committed) {
        const offsets = await highOf(entry.topic);
        const byPartition = new Map(offsets.map((o) => [o.partition, o]));
        let lag = 0;
        for (const partition of entry.partitions) {
          const o = byPartition.get(partition.partition);
          if (o) lag += partitionLag(partition.offset, o.high, o.low);
        }
        topics.push({ topic: entry.topic, lag });
      }
      result.push({
        groupId,
        totalLag: topics.reduce((sum, t) => sum + t.lag, 0),
        topics: topics.sort((a, b) => b.lag - a.lag),
      });
    }
    return result;
  }
}
