import {
  BadRequestException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { CreateImportBatchUseCase } from './create-import-batch.use-case';

const USER = 'user-1';
const ORG = 'org-1';
const CAMPAIGN = 'campaign-1';
const BATCH = 'batch-1';
const EXPIRED = new Date(Date.now() - 1_000);

function build(campaign: unknown) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const importRepo = {
    createBatchIfCampaignActive: jest.fn().mockResolvedValue({ id: BATCH }),
  };
  const useCase = new CreateImportBatchUseCase(
    campaignRepo as never,
    importRepo as never,
  );
  return { useCase, campaignRepo, importRepo };
}

const draft = {
  id: CAMPAIGN,
  organization_id: ORG,
  status: 'draft',
  expires_at: null,
};

describe('CreateImportBatchUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('-> 410 "Campaign has expired" before any write', async () => {
    const { useCase, importRepo } = build({ ...draft, expires_at: EXPIRED });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
    expect(importRepo.createBatchIfCampaignActive).not.toHaveBeenCalled();
  });

  it('-> 400 "CV import is only allowed for draft or published campaigns"', async () => {
    const { useCase } = build({ ...draft, status: 'closed' });
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new BadRequestException(
        'CV import is only allowed for draft or published campaigns',
      ),
    );
  });

  it('-> 410 when the guarded insert matched no row (expired at write boundary)', async () => {
    const { useCase, importRepo } = build(draft);
    importRepo.createBatchIfCampaignActive.mockResolvedValue(null);
    await expect(useCase.execute(USER, CAMPAIGN)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
  });

  it('creates the batch for a published campaign', async () => {
    const { useCase, importRepo } = build({ ...draft, status: 'published' });
    await expect(useCase.execute(USER, CAMPAIGN)).resolves.toEqual({
      id: BATCH,
    });
    expect(importRepo.createBatchIfCampaignActive).toHaveBeenCalledWith({
      campaignId: CAMPAIGN,
      organizationId: ORG,
      createdBy: USER,
    });
  });
});
