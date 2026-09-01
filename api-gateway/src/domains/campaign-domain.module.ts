import { Module } from '@nestjs/common';
import { CampaignsModule } from '../campaigns/campaigns.module';
import { QuestionBankModule } from '../question-bank/question-bank.module';
import { InvitesModule } from '../invites/invites.module';
import { OrganizationsModule } from '../organizations/organizations.module';

/**
 * CampaignDomainModule — HR campaign lifecycle.
 *
 * Groups: campaign CRUD, question bank management, candidate invitations,
 * and organization/workspace management.
 */
@Module({
  imports: [
    OrganizationsModule,
    CampaignsModule,
    QuestionBankModule,
    InvitesModule,
  ],
})
export class CampaignDomainModule {}
