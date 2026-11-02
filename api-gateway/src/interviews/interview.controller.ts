import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseFilters,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { CreateSessionUseCase } from './application/create-session.use-case';
import { SubmitAnswerUseCase } from './application/submit-answer.use-case';
import { GetAnswerSubmissionUseCase } from './application/get-answer-submission.use-case';
import { GetInterviewCheckpointUseCase } from './application/get-interview-checkpoint.use-case';
import { StartInterviewUseCase } from './application/start-interview.use-case';
import { EndSessionUseCase } from './application/end-session.use-case';
import { MarkAwaitingMediaUseCase } from './application/mark-awaiting-media.use-case';
import { CapacityFullFilter } from './capacity-full.filter';
import { InterviewProctoringService } from './interview-proctoring.service';
import { CreateSessionDto } from './dto/create-session.dto';
import { SubmitAnswerDto } from './dto/submit-answer.dto';
import { InterruptSessionDto } from './dto/interrupt-session.dto';
import {
  InterviewSession,
  SessionCheckpoint,
  InterruptResult,
  AnswerSubmissionRecovery,
} from './interfaces';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

@Controller('interviews')
export class InterviewController {
  constructor(
    private readonly createSessionUseCase: CreateSessionUseCase,
    private readonly submitAnswerUseCase: SubmitAnswerUseCase,
    private readonly getAnswerSubmissionUseCase: GetAnswerSubmissionUseCase,
    private readonly getCheckpointUseCase: GetInterviewCheckpointUseCase,
    private readonly startInterviewUseCase: StartInterviewUseCase,
    private readonly endSessionUseCase: EndSessionUseCase,
    private readonly markAwaitingMediaUseCase: MarkAwaitingMediaUseCase,
    private readonly proctoringService: InterviewProctoringService,
  ) {}

  @Post('sessions')
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async createSession(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateSessionDto,
  ): Promise<InterviewSession> {
    return this.createSessionUseCase.execute(user.sub, dto);
  }

  @Post('answers')
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  )
  async submitAnswer(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SubmitAnswerDto,
  ): Promise<{ submission_id: string; status: 'pending' | 'accepted' }> {
    return this.submitAnswerUseCase.execute(user.sub, dto);
  }

  @Get('sessions/:sessionId/submissions/:submissionId')
  async getAnswerSubmission(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Param('submissionId') submissionId: string,
  ): Promise<AnswerSubmissionRecovery> {
    return this.getAnswerSubmissionUseCase.execute(
      user.sub,
      sessionId,
      submissionId,
    );
  }

  @Get('sessions/:sessionId/checkpoint')
  async getCheckpoint(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<SessionCheckpoint> {
    return this.getCheckpointUseCase.execute(user.sub, sessionId);
  }

  @Post('sessions/:sessionId/start')
  @HttpCode(HttpStatus.OK)
  @UseFilters(CapacityFullFilter)
  async startInterview(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<InterviewSession> {
    return this.startInterviewUseCase.execute(user.sub, sessionId);
  }

  @Post('sessions/:sessionId/interrupt')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async interruptSession(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: InterruptSessionDto,
  ): Promise<InterruptResult> {
    return this.proctoringService.interruptSession(user.sub, sessionId, dto);
  }

  @Post('sessions/:sessionId/resume')
  @HttpCode(HttpStatus.OK)
  async resumeSession(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<SessionCheckpoint> {
    return this.proctoringService.resumeSession(user.sub, sessionId);
  }

  @Post('sessions/:sessionId/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  async endSession(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<void> {
    await this.endSessionUseCase.execute(user.sub, sessionId);
  }

  @Post('sessions/:sessionId/awaiting-media')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAwaitingMedia(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<void> {
    await this.markAwaitingMediaUseCase.execute(user.sub, sessionId);
  }
}
