import { Module } from '@nestjs/common';
import { CampaignsModule } from '../campaigns/campaigns.module';
import { QuestionBankModule } from '../question-bank/question-bank.module';
import { InvitesModule } from '../invites/invites.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { HrViewsModule } from '../hr-views/hr-views.module';

/**
 * CampaignDomainModule — HR campaign lifecycle.
 *
 * Groups: campaign CRUD, question bank management, candidate invitations,
 * organization/workspace management and the HR read model (`/hr/*`).
 */
@Module({
  imports: [
    OrganizationsModule,
    CampaignsModule,
    QuestionBankModule,
    InvitesModule,
    HrViewsModule,
  ],
})
export class CampaignDomainModule {}
