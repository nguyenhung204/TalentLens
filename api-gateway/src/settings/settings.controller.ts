import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Request,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { SettingsService } from './settings.service';
import { UpdateSettingDto } from './dto/update-setting.dto';
import { RolesGuard } from '../auth/roles/roles.guard';
import { Roles } from '../auth/roles/roles.decorator';
import { Role } from '../auth/roles/role.enum';

interface BulkUpdateBody {
  settings: { key: string; value: string }[];
}

@Controller('settings')
@UseGuards(RolesGuard)
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  /** GET /settings — list all settings (admin only) */
  @Get()
  @Roles(Role.Admin)
  @HttpCode(HttpStatus.OK)
  findAll() {
    return this.settingsService.findAll();
  }

  /** PATCH /settings/:key — update a single setting */
  @Patch(':key')
  @Roles(Role.Admin)
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  update(
    @Param('key') key: string,
    @Body() dto: UpdateSettingDto,
    @Request() req: { user: { sub: string } },
  ) {
    return this.settingsService.update(key, dto.value, req.user.sub);
  }

  /** POST /settings/bulk — save multiple settings in one transaction */
  @Post('bulk')
  @Roles(Role.Admin)
  @HttpCode(HttpStatus.NO_CONTENT)
  async bulkUpdate(
    @Body() body: BulkUpdateBody,
    @Request() req: { user: { sub: string } },
  ) {
    await this.settingsService.bulkUpdate(body.settings, req.user.sub);
  }
}
