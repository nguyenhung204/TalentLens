import {
  Global,
  Inject,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import type Redis from 'ioredis';
import { ConfigModule } from '@nestjs/config';
import { REDIS_CLIENT, redisProvider } from './redis.provider';

/**
 * Global module so every feature module shares one Redis connection
 * instead of opening its own.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [redisProvider],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisModule.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'end') return;
    await this.redis.quit().catch((error: unknown) => {
      this.logger.warn(`Redis quit failed: ${String(error)}`);
      this.redis.disconnect();
    });
  }
}
