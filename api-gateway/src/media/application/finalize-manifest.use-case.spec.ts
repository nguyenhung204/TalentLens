import { NotFoundException } from '@nestjs/common';
import { FinalizeManifestUseCase } from './finalize-manifest.use-case';

const SESSION_ID = 'session-1';
const CAPTURE = {
  id: 'res-a',
  status: 'verified',
  media_type: 'video',
  question_index: 0,
  chunk_index: 0,
  minio_path: 's3://interview-platform/a.webm',
  byte_size: 10,
};

function setup(previous: { revision: number; manifest: unknown } | null) {
  const client = {};
  const tx = {
    execute: jest.fn((work: (c: unknown) => Promise<unknown>) => work(client)),
  };
  const uploads = {
    listManifestReservations: jest.fn().mockResolvedValue([CAPTURE]),
    findLatestCompleteManifest: jest.fn().mockResolvedValue(previous),
    insertCompleteManifest: jest.fn().mockResolvedValue(undefined),
    requeueRichMediaJob: jest.fn().mockResolvedValue(undefined),
  };
  const mediaRepo = {
    lockMediaManifestRevision: jest
      .fn()
      .mockResolvedValue({ media_manifest_revision: previous?.revision ?? 0 }),
    applyMediaManifestRevision: jest.fn().mockResolvedValue(undefined),
    upsertChunkPlaceholder: jest.fn().mockResolvedValue(undefined),
  };
  const lifecycle = {
    markCampaignCompleted: jest.fn().mockResolvedValue(undefined),
  };
  const outbox = { publishEvent: jest.fn().mockResolvedValue(undefined) };
  const useCase = new FinalizeManifestUseCase(
    uploads as any,
    mediaRepo as any,
    tx as any,
    lifecycle as any,
    outbox as any,
  );
  const run = () => useCase.execute(SESSION_ID, { summary: {} } as any);
  return { run, uploads, mediaRepo, lifecycle, outbox, client };
}

describe('FinalizeManifestUseCase', () => {
  it('locks the session row first, passing the transaction client to every repository call', async () => {
    const { run, mediaRepo, uploads, client } = setup(null);

    await run();

    expect(mediaRepo.lockMediaManifestRevision).toHaveBeenCalledWith(
      client,
      SESSION_ID,
    );
    expect(uploads.listManifestReservations).toHaveBeenCalledWith(
      client,
      SESSION_ID,
    );
    expect(uploads.insertCompleteManifest).toHaveBeenCalledWith(
      client,
      SESSION_ID,
      1,
      expect.any(String),
    );
  });

  it('throws NotFoundException "Session not found" when the lock finds no row', async () => {
    const { run, mediaRepo, uploads } = setup(null);
    mediaRepo.lockMediaManifestRevision.mockResolvedValue(null);

    await expect(run()).rejects.toThrow(NotFoundException);
    await expect(run()).rejects.toThrow('Session not found');
    expect(uploads.listManifestReservations).not.toHaveBeenCalled();
  });

  it('answers with the existing revision and writes nothing for the same verified set', async () => {
    const { run, uploads, mediaRepo, lifecycle, outbox } = setup({
      revision: 3,
      manifest: { chunks: [{ reservation_id: 'res-a' }] },
    });

    await expect(run()).resolves.toEqual({
      revision: 3,
      chunk_count: 1,
      is_complete: true,
    });
    expect(uploads.insertCompleteManifest).not.toHaveBeenCalled();
    expect(mediaRepo.applyMediaManifestRevision).not.toHaveBeenCalled();
    expect(lifecycle.markCampaignCompleted).not.toHaveBeenCalled();
    expect(uploads.requeueRichMediaJob).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });
});
