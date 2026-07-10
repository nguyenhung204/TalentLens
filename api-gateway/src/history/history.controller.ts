import {
  Controller,
  Get,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { HistoryService } from './history.service';
import { GetHistoryDto } from './dto';
import type {
  InterviewSessionSummary,
  InterviewSessionDetail,
  PaginatedResponse,
} from './interfaces';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

@Controller('history')
export class HistoryController {
  constructor(private readonly historyService: HistoryService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @UsePipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  )
  async getHistory(
    @CurrentUser() user: JwtPayload,
    @Query() query: GetHistoryDto,
  ): Promise<PaginatedResponse<InterviewSessionSummary>> {
    return this.historyService.getHistory(user.sub, query.page, query.pageSize);
  }

  @Get(':sessionId')
  @HttpCode(HttpStatus.OK)
  async getSessionDetail(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ): Promise<InterviewSessionDetail> {
    return this.historyService.getSessionDetail(user.sub, sessionId);
  }
}
