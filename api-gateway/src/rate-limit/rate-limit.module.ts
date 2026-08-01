import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RateLimitGuard } from './rate-limit.guard.js';
import { RateLimitService } from './rate-limit.service.js';
import { pgPoolProvider } from './pg.provider.js';
import { redisProvider } from '../common/redis/redis.provider.js';

@Module({
  imports: [ConfigModule],
  providers: [redisProvider, pgPoolProvider, RateLimitService, RateLimitGuard],
  exports: [RateLimitService, RateLimitGuard],
})
export class RateLimitModule {}
