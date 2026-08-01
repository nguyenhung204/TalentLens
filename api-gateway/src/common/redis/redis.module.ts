import { Global, Module } from '@nestjs/common';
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
export class RedisModule {}
