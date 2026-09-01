import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { ReportsModule } from '../reports/report.module';
import { RetentionModule } from '../retention/retention.module';
import { SettingsModule } from '../settings/settings.module';

/**
 * AdminModule — platform administration and observability.
 *
 * Groups: analytics dashboard, PDF/rich-media reports, media retention
 * policy enforcement, and runtime settings management.
 */
@Module({
  imports: [AnalyticsModule, ReportsModule, RetentionModule, SettingsModule],
})
export class AdminModule {}
