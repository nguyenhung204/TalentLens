import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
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
import { isPlatformAdmin } from './admin-report-access';
import { CorrectTranscriptDto } from './dto';
import { ReportReEvaluationService } from './report-reevaluation.service';
import {
  INTEGRITY_TAGS,
  ReportService,
  type IntegrityTagFilter,
} from './report.service';
import { TranscriptCorrectionService } from './transcript-correction.service';

@Controller('reports')
@UseGuards(RolesGuard)
export class ReportController {
  constructor(
    private readonly reports: ReportService,
    private readonly corrections: TranscriptCorrectionService,
    private readonly reEvaluation: ReportReEvaluationService,
  ) {}

  @Get()
  @Roles(Role.Recruiter, Role.Admin)
  listReports(
    @CurrentUser() user: JwtPayload,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('integrityTag') integrityTag?: string,
  ) {
    return this.reports.listReports(user.sub, {
      limit: limit === undefined ? undefined : Number(limit),
      offset: offset === undefined ? undefined : Number(offset),
      integrityTag: parseIntegrityTag(integrityTag),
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
    return this.reports.exportSessionPdf(user.sub, sessionId, accessToken, {
      platformAdmin: isPlatformAdmin(user),
    });
  }

  @Get(':sessionId/audit')
  @Roles(Role.Recruiter, Role.Admin)
  getAudit(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.reports.getSessionAudit(user.sub, sessionId, {
      platformAdmin: isPlatformAdmin(user),
    });
  }

  /** Corrections, re-evaluation status and the "needs re-evaluation" flag. */
  @Get(':sessionId/transcript-review')
  @Roles(Role.Recruiter, Role.Admin)
  getTranscriptReview(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.corrections.getReview(user.sub, sessionId, {
      platformAdmin: isPlatformAdmin(user),
    });
  }

  @Patch(':sessionId/transcript/:questionIndex')
  @Roles(Role.Recruiter, Role.Admin)
  correctTranscript(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Param('questionIndex', ParseIntPipe) questionIndex: number,
    @Body() body: CorrectTranscriptDto,
  ) {
    return this.corrections.correctAnswer(
      user.sub,
      sessionId,
      questionIndex,
      body,
    );
  }

  /** 202: the LLM pass runs in the background; poll transcript-review. */
  @Post(':sessionId/re-evaluate')
  @HttpCode(202)
  @Roles(Role.Recruiter, Role.Admin)
  reEvaluate(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.reEvaluation.request(user.sub, sessionId, {
      platformAdmin: isPlatformAdmin(user),
    });
  }
}

function parseIntegrityTag(
  raw: string | undefined,
): IntegrityTagFilter | undefined {
  if (raw === undefined || raw === '' || raw.toLowerCase() === 'all') {
    return undefined;
  }
  const tag = raw.toUpperCase();
  if (tag === 'NONE' || (INTEGRITY_TAGS as readonly string[]).includes(tag)) {
    return tag as IntegrityTagFilter;
  }
  throw new BadRequestException(
    `integrityTag must be one of ${[...INTEGRITY_TAGS, 'NONE'].join(', ')}`,
  );
}
