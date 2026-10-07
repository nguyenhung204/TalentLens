import {
  Controller,
  Get,
  Headers,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { extractAccessTokenFromCookie } from '../auth/auth-cookies';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { ReportService } from './report.service';

@Controller('reports')
@UseGuards(RolesGuard)
export class ReportController {
  constructor(private readonly reports: ReportService) {}

  @Get()
  @Roles(Role.Recruiter, Role.Admin)
  listReports(
    @CurrentUser() user: JwtPayload,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.reports.listReports(user.sub, {
      limit: limit === undefined ? undefined : Number(limit),
      offset: offset === undefined ? undefined : Number(offset),
    });
  }

  @Get('export/:sessionId/pdf')
  @Roles(Role.Recruiter, Role.Admin)
  exportPdf(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Req() req: Request,
    @Headers('authorization') authorization?: string,
  ) {
    // Puppeteer renders the report by calling the API back, so it needs the
    // caller's access token. Browsers authenticate with the httpOnly cookie;
    // the Bearer header remains for service-to-service callers.
    const accessToken =
      extractAccessTokenFromCookie(req) ??
      (authorization?.replace(/^Bearer\s+/i, '').trim() || undefined);
    return this.reports.exportSessionPdf(user.sub, sessionId, accessToken);
  }

  @Get(':sessionId/audit')
  @Roles(Role.Recruiter, Role.Admin)
  getAudit(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.reports.getSessionAudit(user.sub, sessionId);
  }
}
