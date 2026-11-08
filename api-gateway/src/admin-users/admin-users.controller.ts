import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  AdminUserListQueryDto,
  ChangeUserRolesDto,
  LockUserDto,
} from './admin-users.dto';
import { ChangeUserRolesUseCase } from './application/change-user-roles.use-case';
import { GetUserUseCase } from './application/get-user.use-case';
import { ListUsersUseCase } from './application/list-users.use-case';
import { LockUserUseCase } from './application/lock-user.use-case';
import { UnlockUserUseCase } from './application/unlock-user.use-case';

/** Admin console: users, managed roles and account lock (E9–E13). */
@Controller('admin/users')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminUsersController {
  constructor(
    private readonly listUsers: ListUsersUseCase,
    private readonly getUser: GetUserUseCase,
    private readonly changeRoles: ChangeUserRolesUseCase,
    private readonly lockUser: LockUserUseCase,
    private readonly unlockUser: UnlockUserUseCase,
  ) {}

  @Get()
  list(@Query() query: AdminUserListQueryDto) {
    return this.listUsers.execute(query);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.getUser.execute(id);
  }

  @Put(':id/roles')
  roles(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChangeUserRolesDto,
  ) {
    return this.changeRoles.execute(actor.sub, id, {
      admin: body.admin,
      recruiter: body.recruiter,
    });
  }

  @Post(':id/lock')
  @HttpCode(200)
  lock(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: LockUserDto,
  ) {
    return this.lockUser.execute(actor.sub, id, body.reason);
  }

  @Post(':id/unlock')
  @HttpCode(200)
  unlock(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.unlockUser.execute(actor.sub, id);
  }
}
