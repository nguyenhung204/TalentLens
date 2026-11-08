import { Controller, Get, UseGuards } from '@nestjs/common';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { GetRetentionStatusUseCase } from './application/get-retention-status.use-case';

/** Admin console: media retention policy and latest purge run (E19). */
@Controller('admin/retention')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminRetentionController {
  constructor(private readonly retentionStatus: GetRetentionStatusUseCase) {}

  @Get()
  status() {
    return this.retentionStatus.execute();
  }
}
