/**
 * Internal-only endpoint: GET /internal/settings
 *
 * Returns a flat key→value map of all platform_settings.
 * Not user-authenticated (@Public) but guarded by the service-to-service
 * shared secret INTERNAL_API_TOKEN, sent as the `x-internal-token` header.
 * The gateway port is published to the host, so network position alone is
 * not a trust boundary.
 *
 * ai-service polls this every 60 s to pick up hot-reloaded config.
 */
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { SettingsService } from './settings.service';
import { Public } from '../auth/decorators/public.decorator';
import { InternalTokenGuard } from './internal-token.guard';

@Controller('internal/settings')
export class InternalSettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @Public()
  @UseGuards(InternalTokenGuard)
  @HttpCode(HttpStatus.OK)
  async getFlat(): Promise<Record<string, string>> {
    return this.settingsService.findAllFlat();
  }
}
