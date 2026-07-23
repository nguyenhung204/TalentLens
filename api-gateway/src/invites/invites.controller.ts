import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { GenerateInviteDto } from './dto';
import { InvitesService } from './invites.service';

@Controller('invites')
export class InvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  generate(@CurrentUser() user: JwtPayload, @Body() dto: GenerateInviteDto) {
    return this.invites.generate(user.sub, dto);
  }

  @Public()
  @Get('verify/:token')
  verify(@Param('token') token: string) {
    return this.invites.verify(token);
  }

  @Post(':token/claim')
  claim(@Param('token') token: string, @CurrentUser() user: JwtPayload) {
    return this.invites.claim(token, user);
  }

  @Post(':token/revoke')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter)
  revoke(@Param('token') token: string, @CurrentUser() user: JwtPayload) {
    return this.invites.revoke(user.sub, token);
  }
}
