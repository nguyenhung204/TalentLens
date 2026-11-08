import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka } from 'kafkajs';
import Redis from 'ioredis';
import { DatabaseService } from '../database';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { REDIS_CLIENT } from '../common/redis/redis.provider';

export type DependencyName = 'postgres' | 'redis' | 'kafka' | 'temporal' | 'ai';
export type DependencyStatus = {
  status: 'up' | 'down';
  error?: string;
  /** Wall time of the probe in ms (capped at the timeout). */
  latencyMs: number;
};

/** A probe that has not answered by then is reported down (`error: 'timeout'`). */
export const PROBE_TIMEOUT_MS = 2000;

const TIMED_OUT = Symbol('probe-timeout');

@Injectable()
export class DependencyCheckerService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly grpc: GrpcClientService,
    private readonly config: ConfigService,
  ) {}

  async check(): Promise<Record<DependencyName, DependencyStatus>> {
    const [postgres, redis, kafka, temporal, ai] = await Promise.all([
      this.checkOne('postgres'),
      this.checkOne('redis'),
      this.checkOne('kafka'),
      this.checkOne('temporal'),
      this.checkOne('ai'),
    ]);
    return { postgres, redis, kafka, temporal, ai };
  }

  /** Probe a single dependency (bounded by PROBE_TIMEOUT_MS). */
  checkOne(name: DependencyName): Promise<DependencyStatus> {
    return this.probe(name, () => this.operation(name));
  }

  private operation(name: DependencyName): Promise<unknown> {
    switch (name) {
      case 'postgres':
        return this.db.ping();
      case 'redis':
        return this.redis.ping();
      case 'kafka':
        return this.checkKafka();
      case 'temporal':
        return this.grpc.checkReady('workflow');
      case 'ai':
        return this.grpc.checkReady('ai');
    }
  }

  private async checkKafka(): Promise<void> {
    const kafka = new Kafka({
      clientId: 'api-gateway-readiness',
      brokers: (this.config.get<string>('KAFKA_BROKERS') ?? 'kafka:9092')
        .split(',')
        .map((broker) => broker.trim())
        .filter(Boolean),
      connectionTimeout: 1000,
      requestTimeout: 1000,
      retry: { retries: 0 },
    });
    const admin = kafka.admin();
    await admin.connect();
    await admin.listTopics();
    await admin.disconnect();
  }

  private async probe(
    _name: DependencyName,
    operation: () => Promise<unknown>,
  ): Promise<DependencyStatus> {
    const started = performance.now();
    const elapsed = () =>
      Math.min(
        PROBE_TIMEOUT_MS,
        Math.max(0, Math.round(performance.now() - started)),
      );
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), PROBE_TIMEOUT_MS);
    });
    try {
      // A hung probe keeps running in the background; its late result is ignored.
      const outcome = await Promise.race([
        Promise.resolve().then(operation),
        timeout,
      ]);
      if (outcome === TIMED_OUT) {
        return {
          status: 'down',
          error: 'timeout',
          latencyMs: PROBE_TIMEOUT_MS,
        };
      }
      return { status: 'up', latencyMs: elapsed() };
    } catch (error) {
      return {
        status: 'down',
        error: error instanceof Error ? error.message : String(error),
        latencyMs: elapsed(),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
