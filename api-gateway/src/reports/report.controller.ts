import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { isPlatformAdmin } from './admin-report-access';
import {
  CorrectTranscriptDto,
  SetDecisionDto,
  TranslateReportTextsDto,
} from './dto';
import { ReportDecisionService } from './report-decision.service';
import { ReportReEvaluationService } from './report-reevaluation.service';
import {
  INTEGRITY_TAGS,
  ReportService,
  type IntegrityTagFilter,
} from './report.service';
import { ReportTranslationService } from './report-translation.service';
import { TranscriptCorrectionService } from './transcript-correction.service';

@Controller('reports')
@UseGuards(RolesGuard)
export class ReportController {
  constructor(
    private readonly reports: ReportService,
    private readonly corrections: TranscriptCorrectionService,
    private readonly reEvaluation: ReportReEvaluationService,
    private readonly decisions: ReportDecisionService,
    private readonly translation: ReportTranslationService,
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

  /** Translates AI-written report text into the viewer's language (cached). */
  @Post('translate')
  @HttpCode(200)
  @Roles(Role.Recruiter, Role.Admin)
  async translate(@Body() dto: TranslateReportTextsDto) {
    return {
      texts: await this.translation.translate(dto.target_language, dto.texts),
    };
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

  /** Current HR decision plus its history (admins may read, not decide). */
  @Get(':sessionId/decision')
  @Roles(Role.Recruiter, Role.Admin)
  getDecision(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.decisions.get(user.sub, sessionId, {
      platformAdmin: isPlatformAdmin(user),
    });
  }

  /**
   * The hiring decision is a person's, never the platform's. Organization
   * membership is required (no platform-admin bypass), so an admin outside the
   * organization can read a decision but cannot make one.
   */
  @Put(':sessionId/decision')
  @Roles(Role.Recruiter)
  setDecision(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() body: SetDecisionDto,
  ) {
    return this.decisions.set(user.sub, sessionId, body);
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
