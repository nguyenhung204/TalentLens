import { Module } from '@nestjs/common';
import { AdminOpsModule } from '../admin-ops/admin-ops.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { ReportsModule } from '../reports/report.module';
import { RetentionModule } from '../retention/retention.module';
import { SettingsModule } from '../settings/settings.module';

/**
 * AdminModule — platform administration and observability.
 *
 * Groups: analytics dashboard, PDF/rich-media reports, media retention
 * policy enforcement, runtime settings management, and the operations
 * console (system status, DLQ triage, audit logs).
 */
@Module({
  imports: [
    AnalyticsModule,
    ReportsModule,
    RetentionModule,
    SettingsModule,
    AdminOpsModule,
  ],
})
export class AdminModule {}
