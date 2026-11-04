import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UpdateCampaignUseCase } from './update-campaign.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';

function build(campaign: unknown) {
  const campaignRepo = {
    findScoped: jest.fn().mockResolvedValue(campaign),
    update: jest.fn().mockResolvedValue({ id: CAMPAIGN, title: 'New' }),
  };
  return {
    useCase: new UpdateCampaignUseCase(campaignRepo as never),
    campaignRepo,
  };
}

describe('UpdateCampaignUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build(null);
    await expect(
      useCase.execute(USER, CAMPAIGN, { title: 'x' } as never),
    ).rejects.toThrow(new NotFoundException('Campaign not found'));
  });

  it('-> 400 "Only draft campaigns can be edited"', async () => {
    const { useCase, campaignRepo } = build({
      id: CAMPAIGN,
      status: 'published',
    });
    await expect(
      useCase.execute(USER, CAMPAIGN, { title: 'x' } as never),
    ).rejects.toThrow(
      new BadRequestException('Only draft campaigns can be edited'),
    );
    expect(campaignRepo.update).not.toHaveBeenCalled();
  });

  it('maps null/undefined DTO fields to undefined and parses expires_at', async () => {
    const { useCase, campaignRepo } = build({ id: CAMPAIGN, status: 'draft' });
    await expect(
      useCase.execute(USER, CAMPAIGN, {
        title: 'New',
        job_description_id: null,
        expires_at: '2030-01-01T00:00:00.000Z',
      } as never),
    ).resolves.toEqual({ id: CAMPAIGN, title: 'New' });
    expect(campaignRepo.update).toHaveBeenCalledWith(CAMPAIGN, {
      title: 'New',
      job_description_id: undefined,
      language_preference: undefined,
      expires_at: new Date('2030-01-01T00:00:00.000Z'),
      screen_record_optional: undefined,
    });
  });
});
