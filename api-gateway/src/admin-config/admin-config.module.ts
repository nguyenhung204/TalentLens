import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AdminAuditService } from '../admin-ops/admin-audit.service';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { AdminRateLimitsController } from './admin-rate-limits.controller';
import { AdminRetentionController } from './admin-retention.controller';
import { GetRetentionStatusUseCase } from './application/get-retention-status.use-case';
import { ListRateLimitsUseCase } from './application/list-rate-limits.use-case';
import { UpdateRateLimitUseCase } from './application/update-rate-limit.use-case';

/**
 * Admin console — configuration: rate limits (E17–E18) and retention status
 * (E19), job 005 P6. RateLimitModule (a singleton module, also imported by
 * CoreModule) supplies the live RateLimitService so an edit reloads at once.
 * Repositories come from the global DatabaseModule; the retention policy is
 * a pure env reader shared with RetentionService.
 */
@Module({
  imports: [ConfigModule, RateLimitModule],
  controllers: [AdminRateLimitsController, AdminRetentionController],
  providers: [
    AdminAuditService,
    ListRateLimitsUseCase,
    UpdateRateLimitUseCase,
    GetRetentionStatusUseCase,
  ],
})
export class AdminConfigModule {}
