import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminPageQueryDto } from '../admin-ops/admin-ops.dto';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { AdminOrganizationListQueryDto } from './admin-users.dto';
import { GetOrganizationUseCase } from './application/get-organization.use-case';
import { ListOrganizationMembersUseCase } from './application/list-organization-members.use-case';
import { ListOrganizationsUseCase } from './application/list-organizations.use-case';

/** Admin console: read-only organizations with counts and members (E14–E16). */
@Controller('admin/organizations')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminOrganizationsController {
  constructor(
    private readonly listOrganizations: ListOrganizationsUseCase,
    private readonly getOrganization: GetOrganizationUseCase,
    private readonly listMembers: ListOrganizationMembersUseCase,
  ) {}

  @Get()
  list(@Query() query: AdminOrganizationListQueryDto) {
    return this.listOrganizations.execute(query);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.getOrganization.execute(id);
  }

  @Get(':id/members')
  members(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminPageQueryDto,
  ) {
    return this.listMembers.execute(id, query);
  }
}
