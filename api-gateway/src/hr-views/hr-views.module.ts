import { Module } from '@nestjs/common';
import { RolesGuard } from '../auth/roles/roles.guard';
import { HrViewsController } from './hr-views.controller';
import { ListHrCandidatesUseCase } from './application/list-hr-candidates.use-case';
import { ListHrReportsUseCase } from './application/list-hr-reports.use-case';
import { ListHrMailUseCase } from './application/list-hr-mail.use-case';
import { ListCampaignGroupsUseCase } from './application/list-campaign-groups.use-case';
import { GetHrStatsUseCase } from './application/get-hr-stats.use-case';

/**
 * Read model behind the HR lists and dashboard (`/hr/*`). It joins campaign
 * candidates, invites, sessions, reports and mail, so it belongs to no single
 * write module. Repositories come from the global DatabaseModule.
 */
@Module({
  controllers: [HrViewsController],
  providers: [
    ListHrCandidatesUseCase,
    ListHrReportsUseCase,
    ListHrMailUseCase,
    ListCampaignGroupsUseCase,
    GetHrStatsUseCase,
    RolesGuard,
  ],
})
export class HrViewsModule {}
