import { Injectable } from '@nestjs/common';
import {
  CampaignRepository,
  TransactionManager,
  type TxClient,
} from '../../database';
import { JDService } from '../../job-descriptions/jd.service';
import { CreateCampaignDto, CreateCampaignWithJdDto } from '../dto';
import { assertOrgMember } from './scoped-campaign';

/**
 * Create a campaign for an organization the user belongs to.
 * `executeWithJd` checks membership first, then creates the job description
 * (with its outbox event) and the campaign in ONE transaction: a failed
 * campaign insert rolls the JD back, so no orphan JD is left behind.
 */
@Injectable()
export class CreateCampaignUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly jdService: JDService,
    private readonly tx: TransactionManager,
  ) {}

  async execute(userId: string, dto: CreateCampaignDto) {
    await assertOrgMember(this.campaigns, userId, dto.organization_id);
    return this.insert(userId, dto);
  }

  async executeWithJd(userId: string, dto: CreateCampaignWithJdDto) {
    await assertOrgMember(this.campaigns, userId, dto.organization_id);
    return this.tx.execute(async (client) => {
      const jd = await this.jdService.createJobDescription(
        userId,
        { title: dto.title, description_text: dto.jd_text },
        client,
      );
      return this.insert(userId, { ...dto, job_description_id: jd.id }, client);
    });
  }

  private insert(userId: string, dto: CreateCampaignDto, client?: TxClient) {
    return this.campaigns.create(
      {
        organizationId: dto.organization_id,
        title: dto.title,
        jobDescriptionId: dto.job_description_id,
        languagePreference: dto.language_preference,
        expiresAt: dto.expires_at,
        screenRecordOptional: dto.screen_record_optional,
        createdBy: userId,
      },
      client,
    );
  }
}
