import { NotFoundException } from '@nestjs/common';
import { UpdateImportDraftUseCase } from './update-import-draft.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const ITEM = 'item-1';
const dto = { email: 'A@x.io', full_name: 'A', phone: undefined } as never;

function build(campaign: unknown = { id: CAMPAIGN }) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const importRepo = {
    updateDraftFields: jest.fn().mockResolvedValue({ id: ITEM }),
  };
  const useCase = new UpdateImportDraftUseCase(
    campaignRepo as never,
    importRepo as never,
  );
  return { useCase, importRepo };
}

describe('UpdateImportDraftUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase, importRepo } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(importRepo.updateDraftFields).not.toHaveBeenCalled();
  });

  it('-> 404 "Import item not found or not editable"', async () => {
    const { useCase, importRepo } = build();
    importRepo.updateDraftFields.mockResolvedValue(null);
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new NotFoundException('Import item not found or not editable'),
    );
  });

  it('forwards raw fields (phone null when absent)', async () => {
    const { useCase, importRepo } = build();
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).resolves.toEqual({
      id: ITEM,
    });
    expect(importRepo.updateDraftFields).toHaveBeenCalledWith({
      itemId: ITEM,
      campaignId: CAMPAIGN,
      email: 'A@x.io',
      fullName: 'A',
      phone: null,
    });
  });
});
