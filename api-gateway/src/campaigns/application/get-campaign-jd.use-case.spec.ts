import { NotFoundException } from '@nestjs/common';
import { GetCampaignJdUseCase } from './get-campaign-jd.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const JD = 'jd-1';

function build(campaign: unknown) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const jdService = {
    getJobDescription: jest.fn().mockResolvedValue({ id: JD, title: 'JD' }),
  };
  const useCase = new GetCampaignJdUseCase(
    campaignRepo as never,
    jdService as never,
  );
  return { useCase, campaignRepo, jdService };
}

describe('GetCampaignJdUseCase', () => {
  it('getJd -> 404 "Campaign not found" when the campaign is out of scope', async () => {
    const { useCase } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('getJd -> 404 "No job description linked to this campaign"', async () => {
    const { useCase } = build({ id: CAMPAIGN, job_description_id: null });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('No job description linked to this campaign'),
    );
  });

  it('getJd returns the linked JD', async () => {
    const { useCase, jdService } = build({
      id: CAMPAIGN,
      job_description_id: JD,
    });
    await expect(useCase.execute(USER, CAMPAIGN)).resolves.toEqual({
      id: JD,
      title: 'JD',
    });
    expect(jdService.getJobDescription).toHaveBeenCalledWith(JD);
  });
});
