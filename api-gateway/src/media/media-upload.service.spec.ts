import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  MAX_MEDIA_CHUNK_BYTES,
  MediaUploadService,
} from './media-upload.service';
import { MediaService } from './media.service';
import { FinalizeManifestUseCase } from './application/finalize-manifest.use-case';
import { VerifyMediaChunkUseCase } from './application/verify-media-chunk.use-case';

function buildUploadService(deps: {
  uploads: unknown;
  access: unknown;
  minio?: unknown;
  presign?: unknown;
  mediaRepo?: unknown;
  tx?: unknown;
  lifecycle?: unknown;
  outbox?: unknown;
}) {
  return new MediaUploadService(
    deps.uploads as any,
    deps.access as any,
    (deps.presign ?? {}) as any,
    new VerifyMediaChunkUseCase(deps.uploads as any, (deps.minio ?? {}) as any),
    new FinalizeManifestUseCase(
      deps.uploads as any,
      (deps.mediaRepo ?? {}) as any,
      (deps.tx ?? {}) as any,
      (deps.lifecycle ?? {}) as any,
      (deps.outbox ?? {}) as any,
    ),
  );
}

const SESSION_ID = 'session-1';
const RESERVATION_ID = 'reservation-1';
const OBJECT_NAME = `sessions/${SESSION_ID}/video/q0/chunk-0-${RESERVATION_ID}.webm`;

function webmStat(size: number, contentType = 'video/webm') {
  return { size, metaData: { 'content-type': contentType } };
}

function setup(reservation: Record<string, unknown> = {}, snapshotCount = 0) {
  const db = {
    findReservation: jest.fn().mockResolvedValue({
      id: RESERVATION_ID,
      media_type: 'video',
      minio_path: `s3://interview-platform/${OBJECT_NAME}`,
      ...reservation,
    }),
    countActiveSnapshotReservations: jest.fn().mockResolvedValue(snapshotCount),
    insertPendingReservation: jest.fn().mockResolvedValue(undefined),
    markReservationFailed: jest.fn().mockResolvedValue(undefined),
    markReservationVerified: jest.fn().mockResolvedValue(undefined),
    insertSegment: jest.fn().mockResolvedValue({}),
  };
  const access = {
    assertWriteAccess: jest.fn().mockResolvedValue({ id: SESSION_ID }),
    assertReadAccess: jest.fn(),
  };
  const minio = {
    statObject: jest.fn(),
    removeObject: jest.fn().mockResolvedValue(undefined),
  };
  const presign = {
    presignedPutObject: jest.fn().mockResolvedValue('https://signed'),
  };
  const uploads = buildUploadService({ uploads: db, access, minio, presign });
  const media = new MediaService(
    { insertSegment: db.insertSegment } as any,
    {} as any,
    access as any,
    minio as any,
    presign as any,
    {} as any,
  );
  return { db, minio, presign, uploads, media };
}

describe('MediaUploadService.verifyChunk', () => {
  const verify = (uploads: MediaUploadService, byteSize = 10) =>
    uploads.verifyChunk('user-1', SESSION_ID, {
      reservation_id: RESERVATION_ID,
      byte_size: byteSize,
    });

  it('stores the size MinIO reports, not the client-declared byte_size', async () => {
    const { db, minio, uploads } = setup();
    minio.statObject.mockResolvedValue(webmStat(2_000_000));

    await expect(verify(uploads, 5)).resolves.toEqual({
      verified: true,
      byte_size: 2_000_000,
    });
    expect(db.markReservationVerified).toHaveBeenCalledWith(
      RESERVATION_ID,
      2_000_000,
    );
    expect(db.markReservationFailed).not.toHaveBeenCalled();
  });

  it('accepts a webm content type with codec parameters', async () => {
    const { minio, uploads } = setup();
    minio.statObject.mockResolvedValue(
      webmStat(1000, 'video/webm;codecs=vp9,opus'),
    );

    await expect(verify(uploads)).resolves.toMatchObject({ verified: true });
  });

  it('deletes an oversized chunk, marks the reservation failed and returns 400', async () => {
    const { db, minio, uploads } = setup();
    minio.statObject.mockResolvedValue(webmStat(MAX_MEDIA_CHUNK_BYTES + 1));

    await expect(verify(uploads)).rejects.toThrow(BadRequestException);
    expect(minio.removeObject).toHaveBeenCalledWith(
      'interview-platform',
      OBJECT_NAME,
    );
    expect(db.markReservationFailed).toHaveBeenCalledWith(RESERVATION_ID);
  });

  it('rejects a chunk whose stored content type is not webm', async () => {
    const { minio, uploads } = setup();
    minio.statObject.mockResolvedValue(webmStat(1000, 'text/html'));

    await expect(verify(uploads)).rejects.toThrow(/content type/);
    expect(minio.removeObject).toHaveBeenCalled();
  });

  it('marks failed when the chunk was never uploaded', async () => {
    const { db, minio, uploads } = setup();
    minio.statObject.mockRejectedValue({ code: 'NotFound' });

    await expect(verify(uploads)).rejects.toThrow(/not found in storage/);
    expect(db.markReservationFailed).toHaveBeenCalledWith(RESERVATION_ID);
  });

  it('keeps the reservation retryable on a transient storage error', async () => {
    const { db, minio, uploads } = setup();
    minio.statObject.mockRejectedValue(new Error('ETIMEDOUT'));

    await expect(verify(uploads)).rejects.toThrow('ETIMEDOUT');
    expect(db.markReservationFailed).not.toHaveBeenCalled();
    expect(db.markReservationVerified).not.toHaveBeenCalled();
    expect(minio.removeObject).not.toHaveBeenCalled();
  });
});

describe('MediaUploadService.reserveChunk', () => {
  it('refuses a non-webm content type before presigning', async () => {
    const { presign, uploads } = setup();

    await expect(
      uploads.reserveChunk('user-1', SESSION_ID, {
        media_type: 'video',
        question_index: 0,
        chunk_index: 0,
        content_type: 'application/x-msdownload',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(presign.presignedPutObject).not.toHaveBeenCalled();
  });

  const reserve = (
    uploads: MediaUploadService,
    media_type: 'video' | 'screen' | 'audio' | 'proctor_snapshot',
    content_type: string,
  ) =>
    uploads.reserveChunk('user-1', SESSION_ID, {
      media_type,
      question_index: 2,
      chunk_index: 3,
      content_type,
    });

  it('names a Safari mp4 chunk .mp4 and records the declared type', async () => {
    const { db, presign, uploads } = setup();

    const result = await reserve(
      uploads,
      'video',
      'video/mp4;codecs=avc1,mp4a',
    );

    expect(result.minio_path).toMatch(
      /sessions\/session-1\/video\/q2\/chunk-3-.+\.mp4$/,
    );
    expect(result.content_type).toBe('video/mp4');
    expect(db.insertPendingReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        mediaType: 'video',
        contentType: 'video/mp4',
      }),
    );
    expect(presign.presignedPutObject.mock.calls[0][1]).toMatch(/\.mp4$/);
  });

  it('keeps .webm for Chrome/Firefox recordings', async () => {
    const { uploads } = setup();
    const result = await reserve(uploads, 'screen', 'video/webm;codecs=vp9');
    expect(result.minio_path).toMatch(/\.webm$/);
  });

  it('reserves a JPEG proctoring snapshot under the proctor prefix', async () => {
    const { uploads } = setup();
    const result = await reserve(uploads, 'proctor_snapshot', 'image/jpeg');
    expect(result.object_key).toMatch(
      /^sessions\/session-1\/proctor\/q2\/snapshot-3-.+\.jpg$/,
    );
    expect(result.max_bytes).toBe(200 * 1024);
  });

  it('refuses a video type for a snapshot and a JPEG for a video chunk', async () => {
    const { uploads } = setup();
    await expect(
      reserve(uploads, 'proctor_snapshot', 'video/webm'),
    ).rejects.toThrow(BadRequestException);
    await expect(reserve(uploads, 'video', 'image/jpeg')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('caps proctoring snapshots per session', async () => {
    const { presign, uploads } = setup({}, 20);
    await expect(
      reserve(uploads, 'proctor_snapshot', 'image/jpeg'),
    ).rejects.toThrow(/snapshot limit/);
    expect(presign.presignedPutObject).not.toHaveBeenCalled();
  });
});

describe('MediaUploadService.verifyChunk typed reservations', () => {
  const verify = (uploads: MediaUploadService) =>
    uploads.verifyChunk('user-1', SESSION_ID, {
      reservation_id: RESERVATION_ID,
      byte_size: 1,
    });

  it('accepts an mp4 object for an mp4 reservation', async () => {
    const { minio, uploads } = setup({ content_type: 'video/mp4' });
    minio.statObject.mockResolvedValue(webmStat(5000, 'video/mp4'));
    await expect(verify(uploads)).resolves.toMatchObject({ verified: true });
  });

  it('rejects a webm object stored under an mp4 reservation', async () => {
    const { db, minio, uploads } = setup({ content_type: 'video/mp4' });
    minio.statObject.mockResolvedValue(webmStat(5000, 'video/webm'));
    await expect(verify(uploads)).rejects.toThrow(/does not match/);
    expect(minio.removeObject).toHaveBeenCalled();
    expect(db.markReservationFailed).toHaveBeenCalledWith(RESERVATION_ID);
  });

  it('enforces the 200 KB JPEG policy for snapshots', async () => {
    const { minio, uploads } = setup({
      media_type: 'proctor_snapshot',
      content_type: 'image/jpeg',
    });
    minio.statObject.mockResolvedValue(webmStat(200 * 1024 + 1, 'image/jpeg'));
    await expect(verify(uploads)).rejects.toThrow(/maximum size/);

    minio.statObject.mockResolvedValue(webmStat(30_000, 'image/jpeg'));
    await expect(verify(uploads)).resolves.toMatchObject({ verified: true });
  });
});

describe('MediaService.createSegment', () => {
  const segment = (minio_path: string) => ({
    question_index: 0,
    media_type: 'video' as const,
    minio_path,
    start_ms: 0,
    end_ms: 10_000,
  });

  it('rejects a path outside the session prefix', async () => {
    const { db, minio, media } = setup();

    for (const path of [
      's3://interview-platform/sessions/other-session/q0/video-x.webm',
      `s3://interview-platform/sessions/${SESSION_ID}/../other/x.webm`,
      'users/u1/cvs/x.pdf',
    ]) {
      await expect(
        media.createSegment('user-1', SESSION_ID, segment(path) as any),
      ).rejects.toThrow(BadRequestException);
    }
    expect(minio.statObject).not.toHaveBeenCalled();
    expect(db.insertSegment).not.toHaveBeenCalled();
  });

  it('registers a segment only after the stored object passes the media policy', async () => {
    const { db, minio, media } = setup();
    minio.statObject.mockResolvedValue(webmStat(MAX_MEDIA_CHUNK_BYTES + 1));
    const path = `s3://interview-platform/sessions/${SESSION_ID}/q0/video-abc.webm`;

    await expect(
      media.createSegment('user-1', SESSION_ID, segment(path) as any),
    ).rejects.toThrow(BadRequestException);
    expect(db.insertSegment).not.toHaveBeenCalled();

    minio.statObject.mockResolvedValue(webmStat(1000));
    db.insertSegment.mockResolvedValueOnce({ id: 'm-1' });
    await expect(
      media.createSegment('user-1', SESSION_ID, segment(path) as any),
    ).resolves.toEqual({ id: 'm-1' });
  });
});

describe('MediaUploadService.finalizeManifest idempotency', () => {
  const VERIFIED = [
    {
      id: 'res-a',
      status: 'verified',
      media_type: 'video',
      question_index: 0,
      chunk_index: 0,
      minio_path: 's3://interview-platform/a.webm',
      byte_size: 10,
    },
    {
      id: 'res-b',
      status: 'verified',
      media_type: 'audio',
      question_index: 0,
      chunk_index: 0,
      minio_path: 's3://interview-platform/b.webm',
      byte_size: 10,
    },
  ];

  function finalizeSetup(
    previous: { revision: number; manifest: unknown } | null,
    reservations = VERIFIED,
  ) {
    const client = { query: jest.fn() };
    const tx = {
      execute: jest.fn((work: (c: unknown) => Promise<unknown>) =>
        work(client),
      ),
    };
    const uploads = {
      listManifestReservations: jest.fn().mockResolvedValue(reservations),
      findLatestCompleteManifest: jest.fn().mockResolvedValue(previous),
      insertCompleteManifest: jest.fn().mockResolvedValue(undefined),
      requeueRichMediaJob: jest.fn().mockResolvedValue(undefined),
      resetFailedRichMediaJob: jest.fn().mockResolvedValue(false),
    };
    const mediaRepo = {
      lockMediaManifestRevision: jest.fn().mockResolvedValue({
        media_manifest_revision: previous?.revision ?? 0,
      }),
      applyMediaManifestRevision: jest.fn().mockResolvedValue(undefined),
      upsertChunkPlaceholder: jest.fn().mockResolvedValue(undefined),
    };
    const lifecycle = {
      markCampaignCompleted: jest.fn().mockResolvedValue(undefined),
    };
    const outbox = { publishEvent: jest.fn().mockResolvedValue(undefined) };
    const access = { assertWriteAccess: jest.fn().mockResolvedValue({}) };
    const service = buildUploadService({
      uploads,
      mediaRepo,
      tx,
      lifecycle,
      outbox,
      access,
    });
    const finalize = () =>
      service.finalizeManifest('user-1', SESSION_ID, {
        chunks: [],
        summary: { total: 2 },
      } as any);
    return {
      service,
      finalize,
      uploads,
      mediaRepo,
      lifecycle,
      outbox,
      tx,
      client,
    };
  }

  it('returns the existing revision and writes nothing when the latest complete manifest has the same reservation set', async () => {
    const { finalize, uploads, mediaRepo, lifecycle, outbox } = finalizeSetup({
      revision: 3,
      manifest: {
        revision: 3,
        chunks: [{ reservation_id: 'res-b' }, { reservation_id: 'res-a' }],
      },
    });

    await expect(finalize()).resolves.toEqual({
      revision: 3,
      chunk_count: 2,
      is_complete: true,
    });
    expect(uploads.findLatestCompleteManifest).toHaveBeenCalledTimes(1);
    expect(uploads.insertCompleteManifest).not.toHaveBeenCalled();
    expect(uploads.requeueRichMediaJob).not.toHaveBeenCalled();
    expect(mediaRepo.applyMediaManifestRevision).not.toHaveBeenCalled();
    expect(mediaRepo.upsertChunkPlaceholder).not.toHaveBeenCalled();
    expect(lifecycle.markCampaignCompleted).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });

  it('opens a new revision when a verified reservation is not in the latest manifest', async () => {
    const { finalize, uploads, mediaRepo, outbox } = finalizeSetup({
      revision: 1,
      manifest: { revision: 1, chunks: [{ reservation_id: 'res-a' }] },
    });

    await expect(finalize()).resolves.toEqual({
      revision: 2,
      chunk_count: 2,
      is_complete: true,
    });
    expect(uploads.insertCompleteManifest).toHaveBeenCalledWith(
      expect.anything(),
      SESSION_ID,
      2,
      expect.stringContaining('"reservation_id":"res-b"'),
    );
    expect(uploads.requeueRichMediaJob).toHaveBeenCalledWith(
      expect.anything(),
      SESSION_ID,
      2,
    );
    expect(mediaRepo.applyMediaManifestRevision).toHaveBeenCalledWith(
      expect.anything(),
      SESSION_ID,
      2,
    );
    expect(outbox.publishEvent).toHaveBeenCalledTimes(1);
  });

  it('treats a legacy manifest without reservation ids as different and writes a new revision', async () => {
    const { finalize, uploads } = finalizeSetup({
      revision: 1,
      manifest: { revision: 1, chunks: [{ minio_path: 'legacy' }] },
    });

    await expect(finalize()).resolves.toMatchObject({ revision: 2 });
    expect(uploads.insertCompleteManifest).toHaveBeenCalledTimes(1);
  });

  it('writes revision 1 on the first finalization (no previous manifest)', async () => {
    const { finalize, uploads, outbox } = finalizeSetup(null);

    await expect(finalize()).resolves.toEqual({
      revision: 1,
      chunk_count: 2,
      is_complete: true,
    });
    expect(uploads.insertCompleteManifest).toHaveBeenCalledTimes(1);
    expect(outbox.publishEvent).toHaveBeenCalledTimes(1);
  });

  it('still rejects pending capture chunks before consulting the previous manifest', async () => {
    const { finalize, uploads } = finalizeSetup(
      { revision: 1, manifest: { chunks: [{ reservation_id: 'res-a' }] } },
      [
        VERIFIED[0],
        { ...VERIFIED[0], id: 'res-c', chunk_index: 1, status: 'pending' },
      ],
    );

    await expect(finalize()).rejects.toThrow(
      'Media uploads are still pending; retry finalization shortly',
    );
    expect(uploads.findLatestCompleteManifest).not.toHaveBeenCalled();
    expect(uploads.insertCompleteManifest).not.toHaveBeenCalled();
  });
});

describe('MediaUploadService.finalizeManifest characterization', () => {
  const capture = {
    id: 'res-a',
    status: 'verified',
    media_type: 'video',
    question_index: 2,
    chunk_index: 3,
    minio_path: 's3://interview-platform/a.webm',
    byte_size: 10,
  };

  function build(
    reservations: unknown[],
    sessionRow: unknown = { media_manifest_revision: 4 },
  ) {
    const order: string[] = [];
    const track = (name: string) =>
      jest.fn().mockImplementation(() => {
        order.push(name);
        return Promise.resolve(undefined);
      });
    const client = {};
    const tx = {
      execute: jest.fn((work: (c: unknown) => Promise<unknown>) =>
        work(client),
      ),
    };
    const uploads = {
      listManifestReservations: jest.fn().mockImplementation(() => {
        order.push('list');
        return Promise.resolve(reservations);
      }),
      findLatestCompleteManifest: jest.fn().mockImplementation(() => {
        order.push('findLatest');
        return Promise.resolve(null);
      }),
      insertCompleteManifest: track('insertManifest'),
      requeueRichMediaJob: track('requeue'),
    };
    const mediaRepo = {
      lockMediaManifestRevision: jest.fn().mockImplementation(() => {
        order.push('lock');
        return Promise.resolve(sessionRow);
      }),
      applyMediaManifestRevision: track('apply'),
      upsertChunkPlaceholder: track('placeholder'),
    };
    const lifecycle = { markCampaignCompleted: track('markCompleted') };
    const outbox = { publishEvent: track('publish') };
    const access = {
      assertWriteAccess: jest.fn().mockImplementation(() => {
        order.push('access');
        return Promise.resolve({});
      }),
    };
    const service = buildUploadService({
      uploads,
      mediaRepo,
      tx,
      lifecycle,
      outbox,
      access,
    });
    const finalize = () =>
      service.finalizeManifest('user-1', SESSION_ID, {
        chunks: [],
        summary: { total: 1 },
      } as any);
    return { finalize, order, tx, uploads, mediaRepo, outbox, access };
  }

  it('fails with NotFoundException "Session not found" and writes nothing', async () => {
    const { finalize, order, uploads } = build([capture], null);

    await expect(finalize()).rejects.toThrow(NotFoundException);
    await expect(finalize()).rejects.toThrow('Session not found');
    expect(order).toEqual(['access', 'lock', 'access', 'lock']);
    expect(uploads.listManifestReservations).not.toHaveBeenCalled();
  });

  it('fails with BadRequestException "No verified camera or screen media" without capture chunks', async () => {
    const { finalize, uploads } = build([
      { ...capture, id: 'res-b', media_type: 'audio' },
    ]);

    await expect(finalize()).rejects.toThrow(BadRequestException);
    await expect(finalize()).rejects.toThrow(
      'No verified camera or screen media',
    );
    expect(uploads.findLatestCompleteManifest).not.toHaveBeenCalled();
    expect(uploads.insertCompleteManifest).not.toHaveBeenCalled();
  });

  it('does not open a transaction when write access is denied', async () => {
    const { finalize, access, tx } = build([capture]);
    access.assertWriteAccess.mockRejectedValueOnce(new Error('denied'));

    await expect(finalize()).rejects.toThrow('denied');
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('runs lock -> read -> manifest -> apply -> complete -> placeholders -> job -> outbox, all in one transaction', async () => {
    const { finalize, order, tx, uploads, mediaRepo, outbox } = build([
      capture,
      { ...capture, id: 'res-c', media_type: 'screen', chunk_index: 0 },
    ]);

    await expect(finalize()).resolves.toEqual({
      revision: 5,
      chunk_count: 2,
      is_complete: true,
    });
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(order).toEqual([
      'access',
      'lock',
      'list',
      'findLatest',
      'insertManifest',
      'apply',
      'markCompleted',
      'placeholder',
      'placeholder',
      'requeue',
      'publish',
    ]);
    const manifest = JSON.parse(
      uploads.insertCompleteManifest.mock.calls[0][3],
    );
    expect(manifest).toMatchObject({
      revision: 5,
      summary: { total: 1 },
      chunks: [
        {
          reservation_id: 'res-a',
          media_type: 'video',
          question_index: 2,
          chunk_index: 3,
          minio_path: 's3://interview-platform/a.webm',
          byte_size: 10,
        },
        { reservation_id: 'res-c', media_type: 'screen' },
      ],
    });
    expect(mediaRepo.applyMediaManifestRevision).toHaveBeenCalledWith(
      expect.anything(),
      SESSION_ID,
      5,
    );
    expect(mediaRepo.upsertChunkPlaceholder).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        sessionId: SESSION_ID,
        questionIndex: 2,
        startMs: 30_000,
        endMs: 40_000,
      }),
    );
    expect(uploads.requeueRichMediaJob).toHaveBeenCalledWith(
      expect.anything(),
      SESSION_ID,
      5,
    );
    expect(outbox.publishEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aggregateType: 'session',
        aggregateId: SESSION_ID,
        eventType: 'session.media_ready',
        topic: 'session.media_ready',
        payload: expect.objectContaining({
          sessionId: SESSION_ID,
          revision: 5,
        }),
      }),
    );
  });
});
