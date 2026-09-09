import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../database';
import { RedisModule } from '../common/redis/redis.module';
import { KafkaModule } from '../kafka';
import { AuthModule } from '../auth/auth.module';
import { UserModule } from '../users/user.module';
import { HealthModule } from '../health/health.module';
import { OutboxModule } from '../outbox/outbox.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';

/**
 * CoreModule — foundational infrastructure available to all domain modules.
 *
 * Groups: configuration, database, caching, messaging, auth, and health.
 * These modules are either @Global or re-exported so downstream domain
 * modules can inject their providers without explicit imports.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    RedisModule,
    KafkaModule,
    AuthModule,
    UserModule,
    HealthModule,
    OutboxModule,
    RateLimitModule,
  ],
  exports: [
    DatabaseModule,
    RedisModule,
    KafkaModule,
    AuthModule,
    UserModule,
    HealthModule,
    OutboxModule,
    RateLimitModule,
  ],
})
export class CoreModule {}
