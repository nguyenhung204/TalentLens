import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PublishCampaignUseCase } from './publish-campaign.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function build(
  opts: {
    campaign?: unknown;
    hasQuestions?: boolean;
    pendingImports?: boolean;
  } = {},
) {
  const campaignRepo = {
    findScoped: jest
      .fn()
      .mockResolvedValue(
        opts.campaign === undefined
          ? { id: CAMPAIGN, status: 'draft' }
          : opts.campaign,
      ),
    hasQuestions: jest.fn().mockResolvedValue(opts.hasQuestions ?? true),
    publish: jest.fn().mockResolvedValue({
      id: CAMPAIGN,
      status: 'published',
      created_at: CREATED_AT,
    }),
  };
  const importRepo = {
    hasPendingImports: jest
      .fn()
      .mockResolvedValue(opts.pendingImports ?? false),
  };
  const hrEvents = { emitCampaignUpdated: jest.fn() };
  const useCase = new PublishCampaignUseCase(
    campaignRepo as never,
    importRepo as never,
    hrEvents as never,
  );
  return { useCase, campaignRepo, importRepo, hrEvents };
}

describe('PublishCampaignUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build({ campaign: null });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('-> 400 "Campaign is not a draft"', async () => {
    const { useCase } = build({
      campaign: { id: CAMPAIGN, status: 'published' },
    });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new BadRequestException('Campaign is not a draft'),
    );
  });

  it('-> 400 "Add at least one interview question before publishing"', async () => {
    const { useCase } = build({ hasQuestions: false });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new BadRequestException(
        'Add at least one interview question before publishing',
      ),
    );
  });

  it('-> 400 "Confirm or remove pending CV imports before publishing"', async () => {
    const { useCase, campaignRepo, importRepo } = build({
      pendingImports: true,
    });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new BadRequestException(
        'Confirm or remove pending CV imports before publishing',
      ),
    );
    expect(importRepo.hasPendingImports).toHaveBeenCalledWith(CAMPAIGN);
    expect(campaignRepo.publish).not.toHaveBeenCalled();
  });

  it('publishes, then emits campaign.updated with updatedAt = publish time', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-05-05T10:00:00.000Z'));
    const { useCase, campaignRepo, hrEvents } = build();
    const result = await useCase.execute(USER, CAMPAIGN);
    expect(result.status).toBe('published');
    expect(campaignRepo.publish).toHaveBeenCalledWith(CAMPAIGN);
    expect(hrEvents.emitCampaignUpdated).toHaveBeenCalledWith({
      campaignId: CAMPAIGN,
      status: 'published',
      updatedAt: '2026-05-05T10:00:00.000Z',
      updatedBy: USER,
    });
    expect(campaignRepo.publish.mock.invocationCallOrder[0]).toBeLessThan(
      hrEvents.emitCampaignUpdated.mock.invocationCallOrder[0],
    );
    jest.useRealTimers();
  });
});
