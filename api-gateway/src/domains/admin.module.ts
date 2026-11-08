import { Module } from '@nestjs/common';
import { AdminConfigModule } from '../admin-config/admin-config.module';
import { AdminOpsModule } from '../admin-ops/admin-ops.module';
import { AdminUsersModule } from '../admin-users/admin-users.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { ReportsModule } from '../reports/report.module';
import { RetentionModule } from '../retention/retention.module';
import { SettingsModule } from '../settings/settings.module';

/**
 * AdminModule — platform administration and observability.
 *
 * Groups: analytics dashboard, rich-media reports, media retention
 * policy enforcement, runtime settings management, and the operations
 * console (system status, DLQ triage, audit logs), users & organizations,
 * rate limits and retention status.
 */
@Module({
  imports: [
    AnalyticsModule,
    ReportsModule,
    RetentionModule,
    SettingsModule,
    AdminOpsModule,
    AdminUsersModule,
    AdminConfigModule,
  ],
})
export class AdminModule {}
