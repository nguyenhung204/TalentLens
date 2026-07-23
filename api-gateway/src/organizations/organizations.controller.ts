import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { CreateOrganizationDto, InviteOrganizationMemberDto } from './dto';
import { OrganizationsService } from './organizations.service';

@Controller('organizations')
@UseGuards(RolesGuard)
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  /** Recruiters/admins only — candidates register as HR to create a workspace. */
  @Post()
  @Roles(Role.Recruiter, Role.Admin)
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateOrganizationDto) {
    return this.organizations.create(user.sub, dto);
  }

  @Get()
  @Roles(Role.Candidate, Role.Recruiter, Role.Admin)
  listMine(@CurrentUser() user: JwtPayload) {
    return this.organizations.listMine(user.sub);
  }

  @Get(':orgId')
  @Roles(Role.Recruiter, Role.Admin)
  get(@CurrentUser() user: JwtPayload, @Param('orgId') orgId: string) {
    return this.organizations.get(user.sub, orgId);
  }

  @Post(':orgId/members')
  @Roles(Role.Recruiter, Role.Admin)
  inviteMember(
    @CurrentUser() user: JwtPayload,
    @Param('orgId') orgId: string,
    @Body() dto: InviteOrganizationMemberDto,
  ) {
    return this.organizations.inviteMember(user.sub, orgId, dto);
  }
}
