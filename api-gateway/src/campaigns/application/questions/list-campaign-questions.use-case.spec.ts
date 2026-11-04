import { NotFoundException } from '@nestjs/common';
import { ListCampaignQuestionsUseCase } from './list-campaign-questions.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';

function build(campaign: unknown) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const questionRepo = {
    hydrateEmptyAnswersFromBank: jest.fn().mockResolvedValue(undefined),
    listByCampaign: jest.fn().mockResolvedValue([{ id: 'q-1' }]),
  };
  const useCase = new ListCampaignQuestionsUseCase(
    campaignRepo as never,
    questionRepo as never,
  );
  return { useCase, questionRepo };
}

describe('ListCampaignQuestionsUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase, questionRepo } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(questionRepo.hydrateEmptyAnswersFromBank).not.toHaveBeenCalled();
  });

  it('hydrates empty answers from the bank (outside any tx) and then lists', async () => {
    const { useCase, questionRepo } = build({ id: CAMPAIGN });
    await expect(useCase.execute(USER, CAMPAIGN)).resolves.toEqual([
      { id: 'q-1' },
    ]);
    expect(questionRepo.hydrateEmptyAnswersFromBank).toHaveBeenCalledWith(
      CAMPAIGN,
    );
    expect(
      questionRepo.hydrateEmptyAnswersFromBank.mock.invocationCallOrder[0],
    ).toBeLessThan(questionRepo.listByCampaign.mock.invocationCallOrder[0]);
  });
});
