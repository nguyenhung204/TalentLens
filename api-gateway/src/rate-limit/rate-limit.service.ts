import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { RateLimitConfig } from './interfaces/index.js';
import { REDIS_CLIENT } from '../common/redis/redis.provider.js';
import { PG_POOL } from './pg.provider.js';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number | null;
  currentCount: number;
  maxRequests: number;
}

@Injectable()
export class RateLimitService implements OnModuleInit {
  private readonly logger = new Logger(RateLimitService.name);
  private configs: RateLimitConfig[] = [];

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(PG_POOL) private readonly pgPool: Pool,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadConfigs();
  }

  /**
   * Load rate limit configurations from the database.
   * Called at startup and can be refreshed periodically.
   */
  async loadConfigs(): Promise<void> {
    try {
      const result = await this.pgPool.query<RateLimitConfig>(
        'SELECT id, endpoint_pattern, max_requests, window_seconds FROM rate_limit_config',
      );
      this.configs = result.rows;
      this.logger.log(
        `Loaded ${this.configs.length} rate limit configurations`,
      );
    } catch (error) {
      this.logger.error('Failed to load rate limit configs', error);
      // If we can't load configs, use an empty list (no rate limiting applied)
      this.configs = [];
    }
  }

  /**
   * Find the matching rate limit config for an endpoint.
   * Uses pattern matching against endpoint_pattern column.
   */
  findConfigForEndpoint(endpoint: string): RateLimitConfig | undefined {
    return this.configs.find((config) => {
      // Support wildcard patterns: /api/users/* matches /api/users/123
      const pattern = config.endpoint_pattern
        .replace(/\*/g, '.*')
        .replace(/\//g, '\\/');
      const regex = new RegExp(`^${pattern}$`);
      return regex.test(endpoint);
    });
  }

  /**
   * Check if a request is allowed under the rate limit using sliding window algorithm.
   *
   * Algorithm:
   * 1. Construct Redis key: rate_limit:{userId}:{endpoint}
   * 2. Get current timestamp
   * 3. Remove expired entries (older than window)
   * 4. Count remaining entries
   * 5. If count >= max_requests, reject with Retry-After
   * 6. If allowed, add current timestamp to the sorted set
   */
  async checkRateLimit(
    userId: string,
    endpoint: string,
    config: RateLimitConfig,
  ): Promise<RateLimitResult> {
    const key = `rate_limit:${userId}:${config.endpoint_pattern}`;
    const now = Date.now();
    const windowStart = now - config.window_seconds * 1000;

    // Use a Redis pipeline for atomicity and performance
    const pipeline = this.redis.pipeline();

    // Remove entries older than the sliding window
    pipeline.zremrangebyscore(key, '-inf', windowStart);

    // Count current entries in the window
    pipeline.zcard(key);

    // Get the oldest entry timestamp to calculate Retry-After
    pipeline.zrange(key, 0, 0, 'WITHSCORES');

    const results = await pipeline.exec();

    if (!results) {
      // Redis error - fail open (allow the request)
      this.logger.warn(`Redis pipeline returned null for key ${key}`);
      return {
        allowed: true,
        retryAfterSeconds: null,
        currentCount: 0,
        maxRequests: config.max_requests,
      };
    }

    const currentCount = results[1]![1] as number;

    if (currentCount >= config.max_requests) {
      // Rate limit exceeded - calculate Retry-After
      const oldestEntries = results[2]![1] as string[];
      let retryAfterSeconds = config.window_seconds;

      if (oldestEntries && oldestEntries.length >= 2) {
        // oldestEntries format with WITHSCORES: [member, score, member, score, ...]
        const oldestTimestamp = parseFloat(oldestEntries[1]!);
        const expiresAt = oldestTimestamp + config.window_seconds * 1000;
        retryAfterSeconds = Math.ceil((expiresAt - now) / 1000);
        if (retryAfterSeconds <= 0) {
          retryAfterSeconds = 1;
        }
      }

      return {
        allowed: false,
        retryAfterSeconds,
        currentCount,
        maxRequests: config.max_requests,
      };
    }

    // Request is allowed - add the current timestamp to the sorted set
    // Use timestamp as both score and member (with random suffix for uniqueness)
    const member = `${now}:${Math.random().toString(36).slice(2, 10)}`;
    const addPipeline = this.redis.pipeline();
    addPipeline.zadd(key, now, member);
    // Set expiry on the key to auto-cleanup after the window passes
    addPipeline.expire(key, config.window_seconds + 1);
    await addPipeline.exec();

    return {
      allowed: true,
      retryAfterSeconds: null,
      currentCount: currentCount + 1,
      maxRequests: config.max_requests,
    };
  }
}
