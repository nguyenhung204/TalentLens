import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { UpdateRateLimitDto } from './admin-config.dto';
import { ListRateLimitsUseCase } from './application/list-rate-limits.use-case';
import { UpdateRateLimitUseCase } from './application/update-rate-limit.use-case';

/** Admin console: rate limits, view + edit limits only (E17–E18). */
@Controller('admin/rate-limits')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminRateLimitsController {
  constructor(
    private readonly listRateLimits: ListRateLimitsUseCase,
    private readonly updateRateLimit: UpdateRateLimitUseCase,
  ) {}

  @Get()
  list() {
    return this.listRateLimits.execute();
  }

  @Patch(':id')
  update(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateRateLimitDto,
  ) {
    return this.updateRateLimit.execute(actor.sub, id, {
      maxRequests: body.maxRequests,
      windowSeconds: body.windowSeconds,
      exempt: body.exempt,
    });
  }
}
