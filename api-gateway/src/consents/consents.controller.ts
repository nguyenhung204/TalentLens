import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ConsentsService } from './consents.service';
import { CreateConsentDto } from './dto';

@Controller('consents')
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Post()
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateConsentDto) {
    return this.consents.create(user.sub, dto);
  }

  @Get('sessions/:sessionId')
  getForSession(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.consents.getForSession(user.sub, sessionId);
  }
}
