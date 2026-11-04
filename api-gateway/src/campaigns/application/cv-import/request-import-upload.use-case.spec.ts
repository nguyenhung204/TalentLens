import {
  BadRequestException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { RequestImportUploadUseCase } from './request-import-upload.use-case';

const USER = 'user-1';
const ORG = 'org-1';
const CAMPAIGN = 'campaign-1';
const BATCH = 'batch-1';
const ITEM = 'item-1';
const FILE = 'file-1';
const EXPIRED = new Date(Date.now() - 1_000);
const dto = { filename: 'cv.pdf', file_size: 10 } as never;

function build(
  campaign: unknown = { id: CAMPAIGN, organization_id: ORG, expires_at: null },
) {
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const importRepo = {
    isBatchOpen: jest.fn().mockResolvedValue(true),
    createPendingUploadItemIfCampaignActive: jest
      .fn()
      .mockResolvedValue({ id: ITEM }),
  };
  const files = {
    generateImportBatchUploadUrl: jest
      .fn()
      .mockResolvedValue({ file_id: FILE, upload_url: 'http://put' }),
  };
  const useCase = new RequestImportUploadUseCase(
    campaignRepo as never,
    importRepo as never,
    files as never,
  );
  return { useCase, importRepo, files };
}

describe('RequestImportUploadUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('-> 410 "Campaign has expired"', async () => {
    const { useCase } = build({
      id: CAMPAIGN,
      organization_id: ORG,
      expires_at: EXPIRED,
    });
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
  });

  it('-> 404 "Open import batch not found"', async () => {
    const { useCase, importRepo } = build();
    importRepo.isBatchOpen.mockResolvedValue(false);
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new NotFoundException('Open import batch not found'),
    );
  });

  it('-> 400 "File exceeds 10MB limit"', async () => {
    const { useCase, files } = build();
    await expect(
      useCase.execute(USER, CAMPAIGN, BATCH, {
        filename: 'cv.pdf',
        file_size: 10 * 1024 * 1024 + 1,
      } as never),
    ).rejects.toThrow(new BadRequestException('File exceeds 10MB limit'));
    expect(files.generateImportBatchUploadUrl).not.toHaveBeenCalled();
  });

  it('-> 410 when the guarded item insert matched no row', async () => {
    const { useCase, importRepo } = build();
    importRepo.createPendingUploadItemIfCampaignActive.mockResolvedValue(null);
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
  });

  it('presigns, creates the pending item and returns both', async () => {
    const { useCase, importRepo, files } = build();
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).resolves.toEqual({
      file_id: FILE,
      upload_url: 'http://put',
      import_item_id: ITEM,
    });
    expect(files.generateImportBatchUploadUrl).toHaveBeenCalledWith(ORG, BATCH);
    expect(
      importRepo.createPendingUploadItemIfCampaignActive,
    ).toHaveBeenCalledWith({
      batchId: BATCH,
      campaignId: CAMPAIGN,
      fileId: FILE,
      originalFilename: 'cv.pdf',
    });
  });
});
