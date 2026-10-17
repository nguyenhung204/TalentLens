import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.provider';

const KEY_PREFIX = 'refresh_token:';
const USER_KEY_PREFIX = 'refresh_token_user:';
/** Hash of an already-redeemed token, kept for the refresh lifetime. */
const CONSUMED_KEY_PREFIX = 'refresh_token_consumed:';
/**
 * A rotated token presented again within this window is treated as a benign
 * race (two tabs refreshing at once) rather than theft: it is refused but the
 * user's other sessions survive.
 */
const REUSE_GRACE_MS = 10_000;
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
  private readonly logger = new Logger(RefreshTokenStore.name);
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
    const tokenHash = this.tokenHash(token);
    await this.redis.set(
      `${KEY_PREFIX}${tokenHash}`,
      userId,
      'EX',
      this.ttlSeconds,
    );
    await this.redis.sadd(this.userKey(userId), tokenHash);
    await this.redis.expire(this.userKey(userId), this.ttlSeconds);
    return token;
  }

  /**
   * Single-use redemption: atomically reads and deletes the token so a
   * replayed or concurrently used token can never be redeemed twice.
   * Returns the owning userId, or null when the token is unknown/expired.
   *
   * Reuse detection: every redeemed token leaves a tombstone for the refresh
   * lifetime. Presenting a tombstoned token means a copy leaked (the legit
   * client already rotated past it), so every session of that user is revoked.
   */
  async consume(token: string): Promise<string | null> {
    if (!token) {
      return null;
    }
    const tokenHash = this.tokenHash(token);
    const userId = await this.redis.getdel(`${KEY_PREFIX}${tokenHash}`);
    if (userId) {
      await this.redis.srem(this.userKey(userId), tokenHash);
      await this.redis.set(
        `${CONSUMED_KEY_PREFIX}${tokenHash}`,
        `${userId}|${Date.now()}`,
        'EX',
        this.ttlSeconds,
      );
      return userId;
    }
    const tombstone = await this.redis.get(
      `${CONSUMED_KEY_PREFIX}${tokenHash}`,
    );
    if (tombstone) {
      await this.handleReuse(tombstone);
    }
    return null;
  }

  private async handleReuse(tombstone: string): Promise<void> {
    const [reusedBy, consumedAt] = tombstone.split('|');
    const elapsedMs = Date.now() - Number(consumedAt);
    if (Number.isFinite(elapsedMs) && elapsedMs < REUSE_GRACE_MS) {
      this.logger.debug(
        `Refresh token for user ${reusedBy} reused ${elapsedMs}ms after rotation; treating as concurrent refresh`,
      );
      return;
    }
    this.logger.warn(
      `Security: reuse of an already-rotated refresh token for user ${reusedBy}; revoking all refresh sessions`,
    );
    await this.revokeAll(reusedBy);
  }

  /** Drops a token without redeeming it (logout). */
  async revoke(token: string): Promise<void> {
    if (!token) {
      return;
    }
    const key = this.keyFor(token);
    const userId = await this.redis.get(key);
    await this.redis.del(key);
    if (userId)
      await this.redis.srem(this.userKey(userId), this.tokenHash(token));
  }

  /** Invalidates every refresh session after a password change. */
  async revokeAll(userId: string): Promise<void> {
    const hashes = await this.redis.smembers(this.userKey(userId));
    if (hashes.length)
      await this.redis.del(...hashes.map((hash) => `${KEY_PREFIX}${hash}`));
    await this.redis.del(this.userKey(userId));
  }

  private keyFor(token: string): string {
    return `${KEY_PREFIX}${this.tokenHash(token)}`;
  }

  private userKey(userId: string): string {
    return `${USER_KEY_PREFIX}${userId}`;
  }

  private tokenHash(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }
}
