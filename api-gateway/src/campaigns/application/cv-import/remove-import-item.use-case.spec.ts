import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RemoveImportItemUseCase } from './remove-import-item.use-case';

const USER = 'user-1';
const ORG = 'org-1';
const CAMPAIGN = 'campaign-1';
const BATCH = 'batch-1';
const ITEM = 'item-1';
const FILE = 'file-1';
const CV = 'cv-1';

function build(row: unknown) {
  const client = { tag: 'client' };
  const tx = {
    execute: jest.fn(async (work: (c: object) => Promise<unknown>) =>
      work(client),
    ),
  };
  const campaignRepo = {
    findScoped: jest
      .fn()
      .mockResolvedValue({ id: CAMPAIGN, organization_id: ORG }),
  };
  const cvRepo = { deleteIfOrphaned: jest.fn().mockResolvedValue(true) };
  const importRepo = {
    findItemWithDocumentPath: jest.fn().mockResolvedValue(row),
    deleteItem: jest.fn().mockResolvedValue(undefined),
  };
  const files = {
    buildImportBatchMinioPath: jest.fn(
      (org: string, batch: string, file: string) =>
        `s3://cv-uploads/${org}/${batch}/${file}`,
    ),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  };
  const useCase = new RemoveImportItemUseCase(
    tx as never,
    campaignRepo as never,
    cvRepo as never,
    importRepo as never,
    files as never,
  );
  return { useCase, tx, client, cvRepo, importRepo, files };
}

const ROW = {
  id: ITEM,
  batch_id: BATCH,
  status: 'ready',
  cv_document_id: CV,
  file_id: FILE,
  minio_path: 's3://bucket/path',
};

describe('RemoveImportItemUseCase', () => {
  it('-> 404 "Import item not found"', async () => {
    const { useCase } = build(null);
    await expect(useCase.execute(USER, CAMPAIGN, ITEM)).rejects.toThrow(
      new NotFoundException('Import item not found'),
    );
  });

  it('-> 400 "Confirmed CVs must be removed from the candidate list"', async () => {
    const { useCase, tx } = build({ ...ROW, status: 'confirmed' });
    await expect(useCase.execute(USER, CAMPAIGN, ITEM)).rejects.toThrow(
      new BadRequestException(
        'Confirmed CVs must be removed from the candidate list',
      ),
    );
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('deletes the row + orphaned CV inside the tx, then removes the MinIO object AFTER commit', async () => {
    const { useCase, tx, client, importRepo, cvRepo, files } = build(ROW);
    let committed = false;
    tx.execute.mockImplementation(
      async (work: (c: object) => Promise<unknown>) => {
        const r = await work(client);
        committed = true;
        return r;
      },
    );
    files.deleteObject.mockImplementation(async () => {
      expect(committed).toBe(true);
    });

    await expect(useCase.execute(USER, CAMPAIGN, ITEM)).resolves.toEqual({
      deleted: true,
    });
    expect(importRepo.deleteItem).toHaveBeenCalledWith(client, ITEM);
    expect(cvRepo.deleteIfOrphaned).toHaveBeenCalledWith(CV, client);
    expect(files.deleteObject).toHaveBeenCalledWith('s3://bucket/path');
    // side-effect order: tx (deleteItem, deleteIfOrphaned) -> commit -> MinIO delete
    expect(tx.execute.mock.invocationCallOrder[0]).toBeLessThan(
      files.deleteObject.mock.invocationCallOrder[0],
    );
    expect(importRepo.deleteItem.mock.invocationCallOrder[0]).toBeLessThan(
      cvRepo.deleteIfOrphaned.mock.invocationCallOrder[0],
    );
    expect(cvRepo.deleteIfOrphaned.mock.invocationCallOrder[0]).toBeLessThan(
      files.deleteObject.mock.invocationCallOrder[0],
    );
  });

  it('keeps the object when the CV document is still referenced elsewhere', async () => {
    const { useCase, cvRepo, files } = build(ROW);
    cvRepo.deleteIfOrphaned.mockResolvedValue(false);
    await useCase.execute(USER, CAMPAIGN, ITEM);
    expect(files.deleteObject).not.toHaveBeenCalled();
  });

  it('falls back to the import-batch path when the row has no minio_path', async () => {
    const { useCase, files, cvRepo } = build({
      ...ROW,
      status: 'pending_upload',
      cv_document_id: null,
      minio_path: null,
    });
    await useCase.execute(USER, CAMPAIGN, ITEM);
    expect(cvRepo.deleteIfOrphaned).not.toHaveBeenCalled();
    expect(files.buildImportBatchMinioPath).toHaveBeenCalledWith(
      ORG,
      BATCH,
      FILE,
    );
    expect(files.deleteObject).toHaveBeenCalledWith(
      `s3://cv-uploads/${ORG}/${BATCH}/${FILE}`,
    );
  });

  it('deletes nothing in MinIO when neither minio_path nor file_id exist', async () => {
    const { useCase, files } = build({
      ...ROW,
      status: 'pending_upload',
      cv_document_id: null,
      file_id: null,
      minio_path: null,
    });
    await useCase.execute(USER, CAMPAIGN, ITEM);
    expect(files.deleteObject).not.toHaveBeenCalled();
  });
});
