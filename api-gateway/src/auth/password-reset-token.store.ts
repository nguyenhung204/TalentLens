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

  async issue(userId: string): Promise<string> {
    const token = randomBytes(32).toString('hex');
    const hash = this.hash(token);
    const userKey = `${USER_PREFIX}${userId}`;
    const previousHash = await this.redis.get(userKey);
    if (previousHash) await this.redis.del(`${TOKEN_PREFIX}${previousHash}`);
    await this.redis.set(
      `${TOKEN_PREFIX}${hash}`,
      userId,
      'EX',
      this.ttlSeconds,
    );
    await this.redis.set(userKey, hash, 'EX', this.ttlSeconds);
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
