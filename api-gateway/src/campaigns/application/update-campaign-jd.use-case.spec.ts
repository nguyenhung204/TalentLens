import { NotFoundException } from '@nestjs/common';
import { UpdateCampaignJdUseCase } from './update-campaign-jd.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const JD = 'jd-1';

function build(campaign: unknown) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const jdService = {
    updateJobDescription: jest.fn().mockResolvedValue({ id: JD, title: 'U' }),
  };
  const useCase = new UpdateCampaignJdUseCase(
    campaignRepo as never,
    jdService as never,
  );
  return { useCase, campaignRepo, jdService };
}

describe('UpdateCampaignJdUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build(null);
    await expect(
      useCase.execute(USER, CAMPAIGN, { title: 'x' } as never),
    ).rejects.toThrow(new NotFoundException('Campaign not found'));
  });

  it('updateJd -> 404 "No job description linked to this campaign"', async () => {
    const { useCase } = build({ id: CAMPAIGN, job_description_id: null });
    await expect(
      useCase.execute(USER, CAMPAIGN, { title: 'x' } as never),
    ).rejects.toThrow(
      new NotFoundException('No job description linked to this campaign'),
    );
  });

  it('updateJd forwards (user, jdId, dto) to JDService', async () => {
    const { useCase, jdService } = build({
      id: CAMPAIGN,
      job_description_id: JD,
    });
    await expect(
      useCase.execute(USER, CAMPAIGN, { title: 'x' } as never),
    ).resolves.toEqual({ id: JD, title: 'U' });
    expect(jdService.updateJobDescription).toHaveBeenCalledWith(USER, JD, {
      title: 'x',
    });
  });
});
