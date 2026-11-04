import {
  BadRequestException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfirmImportUploadUseCase } from './confirm-import-upload.use-case';

const USER = 'user-1';
const ORG = 'org-1';
const CAMPAIGN = 'campaign-1';
const BATCH = 'batch-1';
const ITEM = 'item-1';
const FILE = 'file-1';
const EXPIRED = new Date(Date.now() - 1_000);
const MINIO_PATH = `s3://cv-uploads/${ORG}/${BATCH}/${FILE}`;
const dto = {
  import_item_id: ITEM,
  file_id: FILE,
  original_filename: 'cv.pdf',
} as never;

function build(
  campaign: unknown = { id: CAMPAIGN, organization_id: ORG, expires_at: null },
) {
  const client = { tag: 'client' };
  const tx = {
    execute: jest.fn(async (work: (c: object) => Promise<unknown>) =>
      work(client),
    ),
  };
  const campaignRepo = { findScoped: jest.fn().mockResolvedValue(campaign) };
  const cvRepo = {
    insertProcessingDocument: jest.fn().mockResolvedValue(undefined),
  };
  const importRepo = {
    findItemInBatch: jest.fn().mockResolvedValue({ id: ITEM, file_id: FILE }),
    markItemExtracting: jest.fn().mockResolvedValue(undefined),
  };
  const files = {
    buildImportBatchMinioPath: jest.fn(
      (org: string, batch: string, file: string) =>
        `s3://cv-uploads/${org}/${batch}/${file}`,
    ),
    verifyUpload: jest.fn().mockResolvedValue({ size: 1234 }),
  };
  const outbox = { publishEvent: jest.fn().mockResolvedValue('evt-1') };
  const useCase = new ConfirmImportUploadUseCase(
    tx as never,
    campaignRepo as never,
    cvRepo as never,
    importRepo as never,
    files as never,
    outbox as never,
  );
  return { useCase, tx, client, cvRepo, importRepo, files, outbox };
}

describe('ConfirmImportUploadUseCase', () => {
  it('-> 404 "Campaign not found"', async () => {
    const { useCase } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
  });

  it('-> 410 "Campaign has expired"', async () => {
    const { useCase, importRepo } = build({
      id: CAMPAIGN,
      organization_id: ORG,
      expires_at: EXPIRED,
    });
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new GoneException('Campaign has expired'),
    );
    expect(importRepo.findItemInBatch).not.toHaveBeenCalled();
  });

  it('-> 404 "Import item not found"', async () => {
    const { useCase, importRepo } = build();
    importRepo.findItemInBatch.mockResolvedValue(null);
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new NotFoundException('Import item not found'),
    );
    expect(importRepo.findItemInBatch).toHaveBeenCalledWith(
      ITEM,
      BATCH,
      CAMPAIGN,
    );
  });

  it('-> 400 "file_id does not match import item"', async () => {
    const { useCase, importRepo, files } = build();
    importRepo.findItemInBatch.mockResolvedValue({ id: ITEM, file_id: 'x' });
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new BadRequestException('file_id does not match import item'),
    );
    expect(files.verifyUpload).not.toHaveBeenCalled();
  });

  it('verifies the MinIO object BEFORE the tx; document + item + outbox are written INSIDE the tx', async () => {
    const { useCase, tx, client, cvRepo, importRepo, files, outbox } = build();

    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).resolves.toEqual({
      import_item_id: ITEM,
      file_id: FILE,
    });

    expect(files.verifyUpload).toHaveBeenCalledWith(MINIO_PATH);
    // I2: MinIO verify BEFORE the transaction opens
    expect(files.verifyUpload.mock.invocationCallOrder[0]).toBeLessThan(
      tx.execute.mock.invocationCallOrder[0],
    );
    expect(cvRepo.insertProcessingDocument).toHaveBeenCalledWith(client, {
      id: FILE,
      userId: USER,
      organizationId: ORG,
      minioPath: MINIO_PATH,
      originalFilename: 'cv.pdf',
      fileSize: 1234,
    });
    expect(importRepo.markItemExtracting).toHaveBeenCalledWith(
      client,
      ITEM,
      FILE,
    );
    expect(outbox.publishEvent).toHaveBeenCalledWith(client, {
      aggregateType: 'cv_document',
      aggregateId: FILE,
      eventType: 'cv.uploaded',
      topic: 'cv.uploaded',
      payload: {
        userId: USER,
        fileId: FILE,
        minioPath: MINIO_PATH,
        size: 1234,
        importItemId: ITEM,
        campaignId: CAMPAIGN,
      },
    });
    // inside the tx callback: insert document -> mark extracting -> outbox
    const order = [
      cvRepo.insertProcessingDocument,
      importRepo.markItemExtracting,
      outbox.publishEvent,
    ].map((m) => m.mock.invocationCallOrder[0]);
    expect(tx.execute.mock.invocationCallOrder[0]).toBeLessThan(order[0]);
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
  });

  it('does not open the tx when MinIO verification fails', async () => {
    const { useCase, tx, files, outbox } = build();
    files.verifyUpload.mockRejectedValue(new BadRequestException('too big'));
    await expect(useCase.execute(USER, CAMPAIGN, BATCH, dto)).rejects.toThrow(
      new BadRequestException('too big'),
    );
    expect(tx.execute).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });
});
