import { Controller, Get, UseGuards } from '@nestjs/common';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { ListWorkersUseCase } from './application/list-workers.use-case';

/** Admin outbox + workers views (`/admin/ops/...`). Every route is Admin-only. */
@Controller('admin/ops')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminOutboxController {
  constructor(private readonly listWorkers: ListWorkersUseCase) {}

  @Get('workers')
  workers() {
    return this.listWorkers.execute();
  }
}
