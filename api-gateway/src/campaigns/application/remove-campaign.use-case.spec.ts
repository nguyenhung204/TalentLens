import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RemoveCampaignUseCase } from './remove-campaign.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';

function build(opts: { campaign?: unknown; activeInvites?: boolean } = {}) {
  const campaignRepo = {
    findScoped: jest
      .fn()
      .mockResolvedValue(
        opts.campaign === undefined ? { id: CAMPAIGN } : opts.campaign,
      ),
    hasActiveInvites: jest.fn().mockResolvedValue(opts.activeInvites ?? false),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  return {
    useCase: new RemoveCampaignUseCase(campaignRepo as never),
    campaignRepo,
  };
}

describe('RemoveCampaignUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase, campaignRepo } = build({ campaign: null });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(campaignRepo.delete).not.toHaveBeenCalled();
  });

  it('-> 400 "Cannot delete a campaign with an interview in progress"', async () => {
    const { useCase, campaignRepo } = build({ activeInvites: true });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new BadRequestException(
        'Cannot delete a campaign with an interview in progress',
      ),
    );
    expect(campaignRepo.delete).not.toHaveBeenCalled();
  });

  it('deletes and returns { deleted: true }', async () => {
    const { useCase, campaignRepo } = build();
    await expect(useCase.execute(USER, CAMPAIGN)).resolves.toEqual({
      deleted: true,
    });
    expect(campaignRepo.delete).toHaveBeenCalledWith(CAMPAIGN);
  });
});
