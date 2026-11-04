import { Injectable } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { JDService } from '../../job-descriptions/jd.service';
import { CreateCampaignDto, CreateCampaignWithJdDto } from '../dto';
import { assertOrgMember } from './scoped-campaign';

/**
 * Create a campaign for an organization the user belongs to.
 * `executeWithJd` first creates the job description, then the campaign; the
 * two writes are deliberately NOT wrapped in one transaction (legacy
 * behaviour kept as-is: a failed campaign create leaves the JD behind).
 */
@Injectable()
export class CreateCampaignUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly jdService: JDService,
  ) {}

  async execute(userId: string, dto: CreateCampaignDto) {
    await assertOrgMember(this.campaigns, userId, dto.organization_id);
    return this.campaigns.create({
      organizationId: dto.organization_id,
      title: dto.title,
      jobDescriptionId: dto.job_description_id,
      languagePreference: dto.language_preference,
      expiresAt: dto.expires_at,
      screenRecordOptional: dto.screen_record_optional,
      createdBy: userId,
    });
  }

  async executeWithJd(userId: string, dto: CreateCampaignWithJdDto) {
    const jd = await this.jdService.createJobDescription(userId, {
      title: dto.title,
      description_text: dto.jd_text,
    });
    return this.execute(userId, { ...dto, job_description_id: jd.id });
  }
}
