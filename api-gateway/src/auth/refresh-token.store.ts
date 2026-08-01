import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.provider';

const KEY_PREFIX = 'refresh_token:';
const TOKEN_BYTES = 64;
const DEFAULT_EXPIRY_DAYS = 7;
const SECONDS_PER_DAY = 86_400;

/**
 * Refresh tokens live only in Redis, keyed by their SHA-256 hash so a Redis
 * dump never exposes usable tokens. Redis TTL is the single source of truth
 * for expiry, which removes the need for any cleanup job.
 */
@Injectable()
export class RefreshTokenStore {
  private readonly ttlSeconds: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    configService: ConfigService,
  ) {
    const days = Number(
      configService.get<number>('JWT_REFRESH_EXPIRY_DAYS', DEFAULT_EXPIRY_DAYS),
    );
    const safeDays =
      Number.isFinite(days) && days > 0 ? days : DEFAULT_EXPIRY_DAYS;
    this.ttlSeconds = Math.floor(safeDays * SECONDS_PER_DAY);
  }

  /** Seconds until an issued refresh token expires — also the cookie max-age. */
  get ttl(): number {
    return this.ttlSeconds;
  }

  /** Mints a refresh token for a user and returns the raw (unhashed) value. */
  async issue(userId: string): Promise<string> {
    const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
    await this.redis.set(this.keyFor(token), userId, 'EX', this.ttlSeconds);
    return token;
  }

  /**
   * Single-use redemption: atomically reads and deletes the token so a
   * replayed or concurrently used token can never be redeemed twice.
   * Returns the owning userId, or null when the token is unknown/expired.
   */
  async consume(token: string): Promise<string | null> {
    if (!token) {
      return null;
    }
    return this.redis.getdel(this.keyFor(token));
  }

  /** Drops a token without redeeming it (logout). */
  async revoke(token: string): Promise<void> {
    if (!token) {
      return;
    }
    await this.redis.del(this.keyFor(token));
  }

  private keyFor(token: string): string {
    return `${KEY_PREFIX}${crypto
      .createHash('sha256')
      .update(token)
      .digest('hex')}`;
  }
}
