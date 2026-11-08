import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';
import { RateLimitConfig } from './interfaces/index.js';
import { REDIS_CLIENT } from '../common/redis/redis.provider.js';
import { RateLimitConfigRepository } from '../database';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number | null;
  currentCount: number;
  maxRequests: number;
}

/**
 * Built-in never-throttle routes (matched against the route template).
 * `pattern` is the human-readable form shown in the admin console (E17).
 * `/auth/login` and `/admin/rate-limits*` are here so a bad limit can never
 * lock an admin out of fixing it (job 005 I10).
 */
const BUILT_IN_EXEMPT_RULES: ReadonlyArray<{ pattern: string; re: RegExp }> = [
  { pattern: '/health*', re: /^\/health(\/|$)/ },
  { pattern: '/metrics*', re: /^\/metrics(\/|$)/ },
  { pattern: '/socket.io*', re: /^\/socket\.io(\/|$)/ },
  { pattern: '/internal/*', re: /^\/internal\// },
  { pattern: '/auth/refresh', re: /^\/auth\/refresh$/ },
  { pattern: '/auth/login', re: /^\/auth\/login$/ },
  { pattern: '/admin/rate-limits*', re: /^\/admin\/rate-limits(\/|$)/ },
  // Candidate interview hot path: polling, answers, media/audio chunk upload.
  { pattern: '/interviews*', re: /^\/interviews(\/|$)/ },
  { pattern: '/media*', re: /^\/media(\/|$)/ },
];
const BUILT_IN_EXEMPT: RegExp[] = BUILT_IN_EXEMPT_RULES.map((r) => r.re);

/** Readable list of the built-in never-throttled routes (admin console). */
export const BUILT_IN_EXEMPT_PATTERNS: readonly string[] =
  BUILT_IN_EXEMPT_RULES.map((r) => r.pattern);

const RELOAD_INTERVAL_MS = 60_000;
/** How often every replica re-reads rate_limit_config. */
export const RATE_LIMIT_RELOAD_INTERVAL_SECONDS = RELOAD_INTERVAL_MS / 1000;

interface CompiledConfig {
  config: RateLimitConfig;
  regex: RegExp;
  method: string | null;
  literalLength: number;
  wildcards: number;
}

function normalizePath(endpoint: string): string {
  const path = endpoint.split('?')[0];
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

@Injectable()
export class RateLimitService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RateLimitService.name);
  /** Sorted most specific first; first match wins. */
  private compiled: CompiledConfig[] = [];
  private reloadTimer?: NodeJS.Timeout;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly configs: RateLimitConfigRepository,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadConfigs();
    this.reloadTimer = setInterval(() => {
      void this.loadConfigs();
    }, RELOAD_INTERVAL_MS);
    this.reloadTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.reloadTimer) clearInterval(this.reloadTimer);
    this.reloadTimer = undefined;
  }

  /**
   * Load rate limit configurations from the database (startup, then every
   * minute). On failure the previously loaded set is kept (empty at startup),
   * so a DB outage never starts rejecting requests.
   */
  async loadConfigs(): Promise<void> {
    try {
      let rows: RateLimitConfig[];
      try {
        rows = await this.configs.findAll();
      } catch {
        // Migration 53 not applied yet: fall back to the legacy columns.
        rows = await this.configs.findAllLegacy();
      }
      this.compiled = this.compile(rows);
      this.logger.debug(
        `Loaded ${this.compiled.length} rate limit configurations`,
      );
    } catch (error) {
      this.logger.error(
        'Failed to load rate limit configs (keeping previous set)',
        error,
      );
    }
  }

  private compile(rows: RateLimitConfig[]): CompiledConfig[] {
    const out: CompiledConfig[] = [];
    for (const config of rows) {
      try {
        const pattern = normalizePath(config.endpoint_pattern)
          .split('*')
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*');
        out.push({
          config,
          regex: new RegExp(`^${pattern}$`),
          method: config.http_method ? config.http_method.toUpperCase() : null,
          literalLength: config.endpoint_pattern.replace(/\*/g, '').length,
          wildcards: (config.endpoint_pattern.match(/\*/g) ?? []).length,
        });
      } catch (error) {
        this.logger.warn(
          `Ignoring invalid rate limit pattern "${config.endpoint_pattern}": ${String(error)}`,
        );
      }
    }
    // Most specific first: longer literal part, then method-specific, then
    // fewer wildcards, then id for a stable order.
    return out.sort(
      (a, b) =>
        b.literalLength - a.literalLength ||
        Number(b.method !== null) - Number(a.method !== null) ||
        a.wildcards - b.wildcards ||
        String(a.config.id).localeCompare(String(b.config.id)),
    );
  }

  /**
   * Find the rate limit that applies to a route. The most specific matching
   * row wins (deterministic). Returns undefined when nothing matches, the
   * route is on the built-in never-throttle list, or the winning row is an
   * `exempt` allowlist row.
   */
  findConfigForEndpoint(
    endpoint: string,
    method?: string,
  ): RateLimitConfig | undefined {
    const path = normalizePath(endpoint);
    if (BUILT_IN_EXEMPT.some((re) => re.test(path))) return undefined;
    const verb = method?.toUpperCase();
    const hit = this.compiled.find(
      (c) => c.regex.test(path) && (c.method === null || c.method === verb),
    );
    if (!hit || hit.config.exempt) return undefined;
    return hit.config;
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
    try {
      return await this.doCheckRateLimit(userId, config);
    } catch (error) {
      // Fail open: Redis trouble must never block legitimate traffic.
      this.logger.warn(
        `Rate limit check failed for ${endpoint}, allowing request: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        allowed: true,
        retryAfterSeconds: null,
        currentCount: 0,
        maxRequests: config.max_requests,
      };
    }
  }

  private async doCheckRateLimit(
    userId: string,
    config: RateLimitConfig,
  ): Promise<RateLimitResult> {
    const key = `rate_limit:${userId}:${config.http_method ? `${config.http_method.toUpperCase()}:` : ''}${config.endpoint_pattern}`;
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

    const currentCount = results[1][1] as number;

    if (currentCount >= config.max_requests) {
      // Rate limit exceeded - calculate Retry-After
      const oldestEntries = results[2][1] as string[];
      let retryAfterSeconds = config.window_seconds;

      if (oldestEntries && oldestEntries.length >= 2) {
        // oldestEntries format with WITHSCORES: [member, score, member, score, ...]
        const oldestTimestamp = parseFloat(oldestEntries[1]);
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
