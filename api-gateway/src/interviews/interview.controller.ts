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
import { InterviewService } from './interview.service';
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
    private readonly interviewService: InterviewService,
    private readonly proctoringService: InterviewProctoringService,
  ) {}

  @Post('sessions')
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async createSession(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateSessionDto,
  ): Promise<InterviewSession> {
    return this.interviewService.createSession(user.sub, dto);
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
    return this.interviewService.submitAnswer(user.sub, dto);
  }

  @Get('sessions/:sessionId/submissions/:submissionId')
  async getAnswerSubmission(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Param('submissionId') submissionId: string,
  ): Promise<AnswerSubmissionRecovery> {
    return this.interviewService.getAnswerSubmission(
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
    return this.interviewService.getCheckpoint(user.sub, sessionId);
  }

  @Post('sessions/:sessionId/start')
  @HttpCode(HttpStatus.OK)
  @UseFilters(CapacityFullFilter)
  async startInterview(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<InterviewSession> {
    return this.interviewService.startInterview(user.sub, sessionId);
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
    await this.interviewService.endSession(user.sub, sessionId);
  }

  @Post('sessions/:sessionId/awaiting-media')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAwaitingMedia(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<void> {
    await this.interviewService.markAwaitingMedia(user.sub, sessionId);
  }
}
