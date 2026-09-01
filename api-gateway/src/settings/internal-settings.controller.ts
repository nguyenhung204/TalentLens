/**
 * Internal-only endpoint: GET /internal/settings
 *
 * Returns a flat key→value map of all platform_settings.
 * No authentication required — this route is on the same Docker network
 * as ai-service and is NOT exposed via the public CORS origins.
 *
 * ai-service polls this every 60 s to pick up hot-reloaded config.
 */
import { Controller, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { Public } from '../auth/decorators/public.decorator';

@Controller('internal/settings')
export class InternalSettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @Public()
  @HttpCode(HttpStatus.OK)
  async getFlat(): Promise<Record<string, string>> {
    return this.settingsService.findAllFlat();
  }
}
