import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { OutboxListQueryDto } from './admin-ops.dto';
import { GetOutboxEventUseCase } from './application/get-outbox-event.use-case';
import { ListOutboxUseCase } from './application/list-outbox.use-case';
import { ListWorkersUseCase } from './application/list-workers.use-case';
import { RetryOutboxEventUseCase } from './application/retry-outbox-event.use-case';

/** Admin outbox + workers views (`/admin/ops/...`, E2–E5). Every route is Admin-only. */
@Controller('admin/ops')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminOutboxController {
  constructor(
    private readonly listWorkers: ListWorkersUseCase,
    private readonly listOutbox: ListOutboxUseCase,
    private readonly getOutboxEvent: GetOutboxEventUseCase,
    private readonly retryOutboxEvent: RetryOutboxEventUseCase,
  ) {}

  @Get('workers')
  workers() {
    return this.listWorkers.execute();
  }

  @Get('outbox')
  outbox(@Query() query: OutboxListQueryDto) {
    return this.listOutbox.execute(query);
  }

  @Get('outbox/:id')
  outboxDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.getOutboxEvent.execute(id);
  }

  @Post('outbox/:id/retry')
  @HttpCode(200)
  retry(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.retryOutboxEvent.execute(id, actor.sub);
  }
}
