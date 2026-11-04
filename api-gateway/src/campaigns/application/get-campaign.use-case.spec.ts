import { NotFoundException } from '@nestjs/common';
import { GetCampaignUseCase } from './get-campaign.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';

describe('GetCampaignUseCase', () => {
  it('get -> 404 "Campaign not found"', async () => {
    const campaignRepo = { findScoped: jest.fn().mockResolvedValue(null) };
    const useCase = new GetCampaignUseCase(campaignRepo as never);
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('get returns the scoped campaign', async () => {
    const row = { id: CAMPAIGN, status: 'draft' };
    const campaignRepo = { findScoped: jest.fn().mockResolvedValue(row) };
    const useCase = new GetCampaignUseCase(campaignRepo as never);
    await expect(useCase.execute(USER, CAMPAIGN)).resolves.toBe(row);
    expect(campaignRepo.findScoped).toHaveBeenCalledWith(USER, CAMPAIGN);
  });
});
