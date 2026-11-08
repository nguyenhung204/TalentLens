import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { AdminAuditService } from './admin-audit.service';
import {
  AuditLogQueryDto,
  DeadLetterListQueryDto,
  DiscardDeadLetterDto,
  ProblemSessionQueryDto,
  ReplayBatchDto,
  SessionRetryDto,
} from './admin-ops.dto';
import { ListAuditPageUseCase } from './application/list-audit-page.use-case';
import { DeadLettersService } from './dead-letters.service';
import { OpsStatusService } from './ops-status.service';
import { SessionOpsService } from './session-ops.service';

/** Admin operations console (P7). Every route is Admin-only. */
@Controller('admin/ops')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminOpsController {
  constructor(
    private readonly status: OpsStatusService,
    private readonly deadLetters: DeadLettersService,
    private readonly audit: AdminAuditService,
    private readonly sessions: SessionOpsService,
    private readonly auditPage: ListAuditPageUseCase,
  ) {}

  @Get('status')
  getStatus() {
    return this.status.status();
  }

  @Get('dead-letters')
  listDeadLetters(@Query() query: DeadLetterListQueryDto) {
    return this.deadLetters.list(query);
  }

  @Get('dead-letters/:id')
  getDeadLetter(@Param('id', ParseUUIDPipe) id: string) {
    return this.deadLetters.detail(id);
  }

  @Post('dead-letters/replay-batch')
  @HttpCode(HttpStatus.OK)
  async replayBatch(
    @CurrentUser() user: JwtPayload,
    @Body() body: ReplayBatchDto,
  ) {
    return { results: await this.deadLetters.replayBatch(body.ids, user.sub) };
  }

  @Post('dead-letters/:id/replay')
  @HttpCode(HttpStatus.OK)
  replay(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.deadLetters.replay(id, user.sub);
  }

  @Post('dead-letters/:id/discard')
  @HttpCode(HttpStatus.OK)
  discard(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DiscardDeadLetterDto,
  ) {
    return this.deadLetters.discard(id, user.sub, body.note);
  }

  /** Numbered pages when `page` is given (E7), keyset cursor otherwise. */
  @Get('audit-logs')
  auditLogs(@Query() query: AuditLogQueryDto) {
    if (query.page !== undefined) return this.auditPage.execute(query);
    return this.audit.list(query);
  }

  @Get('sessions')
  problemSessions(@Query() query: ProblemSessionQueryDto) {
    return this.sessions.listProblemSessions({
      ...query,
      status: query.status || undefined,
    });
  }

  @Post('sessions/:id/retry')
  @HttpCode(HttpStatus.OK)
  retrySession(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SessionRetryDto,
  ) {
    return this.sessions.retry(id, body.step, user.sub);
  }
}
