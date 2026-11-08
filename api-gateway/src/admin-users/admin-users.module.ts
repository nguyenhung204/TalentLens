import { Module } from '@nestjs/common';
import { AdminAuditService } from '../admin-ops/admin-audit.service';
import { AuthModule } from '../auth/auth.module';
import { HrEventsModule } from '../realtime/hr-events.module';
import { AdminOrganizationsController } from './admin-organizations.controller';
import { AdminUsersController } from './admin-users.controller';
import { ChangeUserRolesUseCase } from './application/change-user-roles.use-case';
import { GetOrganizationUseCase } from './application/get-organization.use-case';
import { GetUserUseCase } from './application/get-user.use-case';
import { ListOrganizationMembersUseCase } from './application/list-organization-members.use-case';
import { ListOrganizationsUseCase } from './application/list-organizations.use-case';
import { ListUsersUseCase } from './application/list-users.use-case';
import { LockUserUseCase } from './application/lock-user.use-case';
import { UnlockUserUseCase } from './application/unlock-user.use-case';

/**
 * Admin console — people: users & roles with account lock (job 005 P4) and
 * read-only organizations (P5).
 * AuthModule supplies session revocation, HrEventsModule the socket
 * disconnect; repositories come from the global DatabaseModule.
 * AdminAuditService is a stateless writer over AuditLogRepository, provided
 * here too so this module does not pull the whole ops console in.
 */
@Module({
  imports: [AuthModule, HrEventsModule],
  controllers: [AdminUsersController, AdminOrganizationsController],
  providers: [
    AdminAuditService,
    ListUsersUseCase,
    GetUserUseCase,
    ChangeUserRolesUseCase,
    LockUserUseCase,
    UnlockUserUseCase,
    ListOrganizationsUseCase,
    GetOrganizationUseCase,
    ListOrganizationMembersUseCase,
  ],
})
export class AdminUsersModule {}
