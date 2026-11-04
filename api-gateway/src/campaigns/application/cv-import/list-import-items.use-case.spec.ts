import { NotFoundException } from '@nestjs/common';
import { ListImportItemsUseCase } from './list-import-items.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';

function build(campaign: unknown) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const importRepo = {
    listItemsByCampaign: jest.fn().mockResolvedValue([{ id: 'item-1' }]),
  };
  const useCase = new ListImportItemsUseCase(
    campaignRepo as never,
    importRepo as never,
  );
  return { useCase, importRepo };
}

describe('ListImportItemsUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase, importRepo } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(importRepo.listItemsByCampaign).not.toHaveBeenCalled();
  });

  it('lists campaign items', async () => {
    const { useCase, importRepo } = build({ id: CAMPAIGN });
    await expect(useCase.execute(USER, CAMPAIGN)).resolves.toEqual([
      { id: 'item-1' },
    ]);
    expect(importRepo.listItemsByCampaign).toHaveBeenCalledWith(CAMPAIGN);
  });
});
