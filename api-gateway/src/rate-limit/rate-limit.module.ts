import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { RateLimitGuard } from './rate-limit.guard.js';
import { RateLimitService } from './rate-limit.service.js';
import { redisProvider } from '../common/redis/redis.provider.js';

@Module({
  imports: [ConfigModule],
  providers: [
    redisProvider,
    RateLimitService,
    RateLimitGuard,
    {
      provide: APP_GUARD,
      useExisting: RateLimitGuard,
    },
  ],
  exports: [RateLimitService, RateLimitGuard],
})
export class RateLimitModule {}
