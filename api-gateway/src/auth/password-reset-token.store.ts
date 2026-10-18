import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.provider';

const TOKEN_PREFIX = 'password_reset:';
const USER_PREFIX = 'password_reset_user:';
const DEFAULT_TTL_SECONDS = 60 * 60;

/** One-use password-reset tokens; Redis TTL removes expired records. */
@Injectable()
export class PasswordResetTokenStore {
  private readonly ttlSeconds: number;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService,
  ) {
    const configured = Number(
      config.get('PASSWORD_RESET_TTL_SECONDS', DEFAULT_TTL_SECONDS),
    );
    this.ttlSeconds =
      Number.isFinite(configured) && configured > 0
        ? Math.floor(configured)
        : DEFAULT_TTL_SECONDS;
  }

  /**
   * Keeps exactly one live token per user without a read-then-write race:
   * the new token is stored first, then `SET ... GET` swaps the per-user
   * pointer atomically and returns the hash it replaced, which is deleted.
   * Two concurrent issues each delete the other's (or the old) token, so the
   * survivor is always the one the pointer names.
   */
  async issue(userId: string): Promise<string> {
    const token = randomBytes(32).toString('hex');
    const hash = this.hash(token);
    await this.redis.set(
      `${TOKEN_PREFIX}${hash}`,
      userId,
      'EX',
      this.ttlSeconds,
    );
    const previousHash = await this.redis.set(
      `${USER_PREFIX}${userId}`,
      hash,
      'EX',
      this.ttlSeconds,
      'GET',
    );
    if (previousHash && previousHash !== hash) {
      await this.redis.del(`${TOKEN_PREFIX}${previousHash}`);
    }
    return token;
  }

  async consume(token: string): Promise<string | null> {
    if (!token) return null;
    const userId = await this.redis.getdel(
      `${TOKEN_PREFIX}${this.hash(token)}`,
    );
    if (userId) await this.redis.del(`${USER_PREFIX}${userId}`);
    return userId;
  }

  async revoke(token: string): Promise<void> {
    if (!token) return;
    const key = `${TOKEN_PREFIX}${this.hash(token)}`;
    const userId = await this.redis.get(key);
    await this.redis.del(key);
    if (userId) await this.redis.del(`${USER_PREFIX}${userId}`);
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
