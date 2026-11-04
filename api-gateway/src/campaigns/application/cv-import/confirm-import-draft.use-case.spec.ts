import {
  BadRequestException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfirmImportDraftUseCase } from './confirm-import-draft.use-case';

const USER = 'user-1';
const ORG = 'org-1';
const CAMPAIGN = 'campaign-1';
const ITEM = 'item-1';
const CV = 'cv-1';
const EXPIRED = new Date(Date.now() - 1_000);
const dto = {
  email: '  Jane@Example.com ',
  full_name: ' Jane Doe ',
  phone: ' 0900 ',
} as never;

function build(opts: { campaign?: unknown; item?: unknown } = {}) {
  const client = { tag: 'client' };
  const tx = {
    execute: jest.fn(async (work: (c: object) => Promise<unknown>) =>
      work(client),
    ),
  };
  const campaignRepo = {
    findScoped: jest
      .fn()
      .mockResolvedValue(
        opts.campaign === undefined
          ? { id: CAMPAIGN, organization_id: ORG, expires_at: null }
          : opts.campaign,
      ),
  };
  const cvRepo = { assignOwner: jest.fn().mockResolvedValue(undefined) };
  const candidateRepo = {
    existsInCampaign: jest.fn().mockResolvedValue(false),
    upsert: jest.fn().mockResolvedValue({ id: 'cand-1' }),
    linkToCampaignIfActive: jest.fn().mockResolvedValue(true),
  };
  const importRepo = {
    findItem: jest.fn().mockResolvedValue(
      opts.item === undefined
        ? {
            id: ITEM,
            status: 'ready',
            candidate_id: null,
            cv_document_id: CV,
          }
        : opts.item,
    ),
    markItemDuplicate: jest.fn().mockResolvedValue(undefined),
    markItemConfirmed: jest
      .fn()
      .mockResolvedValue({ id: ITEM, status: 'confirmed' }),
  };
  const useCase = new ConfirmImportDraftUseCase(
    tx as never,
    campaignRepo as never,
    cvRepo as never,
    candidateRepo as never,
    importRepo as never,
  );
  return { useCase, tx, client, cvRepo, candidateRepo, importRepo };
}

describe('ConfirmImportDraftUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build({ campaign: null });
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('-> 410 "Campaign has expired"', async () => {
    const { useCase } = build({
      campaign: { id: CAMPAIGN, organization_id: ORG, expires_at: EXPIRED },
    });
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
  });

  it('-> 404 "Import item not found"', async () => {
    const { useCase } = build({ item: null });
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new NotFoundException('Import item not found'),
    );
  });

  it('-> 400 "Import item cannot be confirmed yet" for a non-confirmable status', async () => {
    const { useCase, tx } = build({ item: { id: ITEM, status: 'extracting' } });
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new BadRequestException('Import item cannot be confirmed yet'),
    );
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('marks duplicate inside the tx and -> 400 "A candidate with this email is already in the campaign"', async () => {
    const { useCase, importRepo, candidateRepo, client } = build();
    candidateRepo.existsInCampaign.mockResolvedValue(true);
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new BadRequestException(
        'A candidate with this email is already in the campaign',
      ),
    );
    expect(candidateRepo.existsInCampaign).toHaveBeenCalledWith(
      CAMPAIGN,
      'jane@example.com',
      null,
      client,
    );
    expect(importRepo.markItemDuplicate).toHaveBeenCalledWith(client, ITEM);
    expect(candidateRepo.upsert).not.toHaveBeenCalled();
  });

  it('-> 410 "Campaign has expired" when the guarded link matched no row', async () => {
    const { useCase, candidateRepo, importRepo } = build();
    candidateRepo.linkToCampaignIfActive.mockResolvedValue(false);
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
    expect(importRepo.markItemConfirmed).not.toHaveBeenCalled();
  });

  it('normalizes email/name/phone, upserts, links, assigns the CV owner and confirms (all in tx)', async () => {
    const { useCase, tx, client, candidateRepo, cvRepo, importRepo } = build();
    await expect(useCase.execute(USER, CAMPAIGN, ITEM, dto)).resolves.toEqual({
      id: ITEM,
      status: 'confirmed',
    });
    expect(candidateRepo.upsert).toHaveBeenCalledWith(
      {
        organizationId: ORG,
        email: 'jane@example.com',
        fullName: 'Jane Doe',
        phone: '0900',
      },
      client,
    );
    expect(candidateRepo.linkToCampaignIfActive).toHaveBeenCalledWith(client, {
      campaignId: CAMPAIGN,
      candidateId: 'cand-1',
      cvDocumentId: CV,
    });
    expect(cvRepo.assignOwner).toHaveBeenCalledWith(CV, ORG, 'cand-1', client);
    expect(importRepo.markItemConfirmed).toHaveBeenCalledWith(client, {
      itemId: ITEM,
      candidateId: 'cand-1',
      email: 'jane@example.com',
      fullName: 'Jane Doe',
      phone: '0900',
    });
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(tx.execute.mock.invocationCallOrder[0]).toBeLessThan(
      candidateRepo.existsInCampaign.mock.invocationCallOrder[0],
    );
  });

  it('skips assignOwner when the item has no CV document and phone becomes null', async () => {
    const { useCase, cvRepo, candidateRepo } = build({
      item: {
        id: ITEM,
        status: 'needs_review',
        candidate_id: null,
        cv_document_id: null,
      },
    });
    await useCase.execute(USER, CAMPAIGN, ITEM, {
      email: 'a@b.c',
      full_name: 'A',
    } as never);
    expect(cvRepo.assignOwner).not.toHaveBeenCalled();
    expect(candidateRepo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ phone: null }),
      expect.anything(),
    );
  });
});
