import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const REDIS_CLIENT = 'REDIS_CLIENT';

/**
 * Single shared ioredis connection for the whole gateway.
 * Consumers inject it with `@Inject(REDIS_CLIENT)`.
 */
export const redisProvider: Provider = {
  provide: REDIS_CLIENT,
  useFactory: (configService: ConfigService): Redis => {
    const redisUrl =
      configService.get<string>('REDIS_URL') ?? 'redis://redis:6379';
    return new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      retryStrategy(times: number) {
        return Math.min(times * 100, 3000);
      },
    });
  },
  inject: [ConfigService],
};
