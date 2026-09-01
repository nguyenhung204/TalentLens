import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { InternalSettingsController } from './internal-settings.controller';
import { SettingsService } from './settings.service';

@Module({
  controllers: [SettingsController, InternalSettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
