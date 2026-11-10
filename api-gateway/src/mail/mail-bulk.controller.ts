import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { RouteThrottle } from '../rate-limit/route-throttle.guard';
import { BulkAudienceDto, BulkSendByFilterDto } from './dto';
import { ResolveBulkAudienceUseCase } from './application/resolve-bulk-audience.use-case';
import { BulkSendByFilterUseCase } from './application/bulk-send-by-filter.use-case';

/** Campaign-wide invitation mail: preview the audience, then send by filter. */
@Controller('mail')
@UseGuards(RolesGuard)
@Roles(Role.Recruiter)
export class MailBulkController {
  constructor(
    private readonly resolveAudience: ResolveBulkAudienceUseCase,
    private readonly sendByFilter: BulkSendByFilterUseCase,
  ) {}

  @Post('bulk-send/audience')
  @HttpCode(HttpStatus.OK)
  @RouteThrottle({
    name: 'mail-bulk-audience',
    limit: 60,
    windowSeconds: 60,
    by: 'user',
  })
  audience(@CurrentUser() user: JwtPayload, @Body() dto: BulkAudienceDto) {
    return this.resolveAudience.execute({
      actorUserId: user.sub,
      organizationId: dto.organization_id,
      campaignId: dto.campaign_id,
      mailed: dto.mailed,
      q: dto.q,
    });
  }

  @Post('bulk-send/by-filter')
  @HttpCode(HttpStatus.OK)
  @RouteThrottle({
    name: 'mail-bulk-send-filter',
    limit: 10,
    windowSeconds: 60,
    by: 'user',
  })
  byFilter(@CurrentUser() user: JwtPayload, @Body() dto: BulkSendByFilterDto) {
    return this.sendByFilter.execute({
      actorUserId: user.sub,
      organizationId: dto.organization_id,
      campaignId: dto.campaign_id,
      mailed: dto.mailed,
      q: dto.q,
      expectedCount: dto.expected_count,
      expectedHash: dto.expected_hash,
      subject: dto.subject,
      body: dto.body,
      designHtml: dto.design_html,
      language: dto.language,
    });
  }
}
