import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { setAccessTokenCookie } from '../auth/auth-cookies';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { GenerateInviteDto } from './dto';
import { SendInvitationEmailDto } from '../mail/dto';
import { InvitesService, SCOPED_SESSION_TTL_SECONDS } from './invites.service';
import { MailService } from '../mail/mail.service';
import { RouteThrottle } from '../rate-limit/route-throttle.guard';

@Controller('invites')
export class InvitesController {
  constructor(
    private readonly invites: InvitesService,
    private readonly mail: MailService,
    private readonly configService: ConfigService,
  ) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  @RouteThrottle({
    name: 'invite-generate',
    limit: 60,
    windowSeconds: 60,
    by: 'user',
  })
  generate(@CurrentUser() user: JwtPayload, @Body() dto: GenerateInviteDto) {
    return this.invites.generate(user.sub, dto);
  }

  @Post('prepare')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  @RouteThrottle({
    name: 'invite-generate',
    limit: 60,
    windowSeconds: 60,
    by: 'user',
  })
  prepare(@CurrentUser() user: JwtPayload, @Body() dto: GenerateInviteDto) {
    return this.invites.generate(user.sub, dto);
  }

  @Post(':id/email-drafts')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  emailDrafts(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.mail.getInvitationEmailDrafts({
      inviteId: id,
      actorUserId: user.sub,
    });
  }

  @Post(':id/send')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  @RouteThrottle({
    name: 'invite-send',
    limit: 30,
    windowSeconds: 60,
    by: 'user',
  })
  send(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: SendInvitationEmailDto,
  ) {
    return this.mail.sendInvitationEmail({
      inviteId: id,
      actorUserId: user.sub,
      subject: dto.subject,
      body: dto.body,
    });
  }

  @Public()
  @Get('verify/:token')
  verify(@Param('token') token: string) {
    return this.invites.verify(token);
  }

  /**
   * Claiming an invite swaps the caller's access cookie for a session-scoped
   * JWT. The token stays in the httpOnly cookie and never reaches the body.
   */
  @Post(':token/claim')
  @RouteThrottle({
    name: 'invite-claim',
    limit: 20,
    windowSeconds: 60,
    by: 'user',
  })
  async claim(
    @Param('token') token: string,
    @CurrentUser() user: JwtPayload,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { access_token, ...claim } = await this.invites.claim(token, user);
    setAccessTokenCookie(
      res,
      this.configService,
      access_token,
      SCOPED_SESSION_TTL_SECONDS,
    );
    return claim;
  }

  @Post(':token/revoke')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  revoke(@Param('token') token: string, @CurrentUser() user: JwtPayload) {
    return this.invites.revoke(user.sub, token);
  }
}
