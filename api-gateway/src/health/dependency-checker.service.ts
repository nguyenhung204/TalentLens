import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka } from 'kafkajs';
import Redis from 'ioredis';
import { DatabaseService } from '../database';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { REDIS_CLIENT } from '../common/redis/redis.provider';

export type DependencyName = 'postgres' | 'redis' | 'kafka' | 'temporal' | 'ai';
export type DependencyStatus = { status: 'up' | 'down'; error?: string };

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
      this.probe('postgres', () => this.db.query('SELECT 1')),
      this.probe('redis', () => this.redis.ping()),
      this.probe('kafka', () => this.checkKafka()),
      this.probe('temporal', () => this.grpc.checkReady('workflow')),
      this.probe('ai', () => this.grpc.checkReady('ai')),
    ]);
    return { postgres, redis, kafka, temporal, ai };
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
    try {
      await operation();
      return { status: 'up' };
    } catch (error) {
      return {
        status: 'down',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
