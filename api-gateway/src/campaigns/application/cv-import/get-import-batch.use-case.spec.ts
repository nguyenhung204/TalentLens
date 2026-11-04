import { NotFoundException } from '@nestjs/common';
import { GetImportBatchUseCase } from './get-import-batch.use-case';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const BATCH = 'batch-1';
const ITEM = 'item-1';

function build(opts: { campaign?: unknown; batch?: unknown } = {}) {
  const campaignRepo = {
    findScoped: jest
      .fn()
      .mockResolvedValue(
        opts.campaign === undefined ? { id: CAMPAIGN } : opts.campaign,
      ),
  };
  const importRepo = {
    findBatch: jest
      .fn()
      .mockResolvedValue(opts.batch === undefined ? { id: BATCH } : opts.batch),
    listItemsByBatch: jest.fn().mockResolvedValue([{ id: ITEM }]),
  };
  const useCase = new GetImportBatchUseCase(
    campaignRepo as never,
    importRepo as never,
  );
  return { useCase, importRepo };
}

describe('GetImportBatchUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase, importRepo } = build({ campaign: null });
    await expect(useCase.execute(USER, CAMPAIGN, BATCH)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(importRepo.findBatch).not.toHaveBeenCalled();
  });

  it('-> 404 "Import batch not found"', async () => {
    const { useCase } = build({ batch: null });
    await expect(useCase.execute(USER, CAMPAIGN, BATCH)).rejects.toThrow(
      new NotFoundException('Import batch not found'),
    );
  });

  it('returns the batch with its items', async () => {
    const { useCase, importRepo } = build();
    await expect(useCase.execute(USER, CAMPAIGN, BATCH)).resolves.toEqual({
      id: BATCH,
      items: [{ id: ITEM }],
    });
    expect(importRepo.findBatch).toHaveBeenCalledWith(BATCH, CAMPAIGN);
    expect(importRepo.listItemsByBatch).toHaveBeenCalledWith(BATCH);
  });
});
