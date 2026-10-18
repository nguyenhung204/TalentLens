import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { InternalSettingsController } from './internal-settings.controller';
import { SettingsService } from './settings.service';
import { AdminAuditService } from '../admin-ops/admin-audit.service';

@Module({
  controllers: [SettingsController, InternalSettingsController],
  providers: [SettingsService, AdminAuditService],
  exports: [SettingsService],
})
export class SettingsModule {}
