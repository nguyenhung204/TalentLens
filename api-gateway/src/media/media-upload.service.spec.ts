import { BadRequestException } from '@nestjs/common';
import {
  MAX_MEDIA_CHUNK_BYTES,
  MediaUploadService,
} from './media-upload.service';
import { MediaService } from './media.service';

const SESSION_ID = 'session-1';
const RESERVATION_ID = 'reservation-1';
const OBJECT_NAME = `sessions/${SESSION_ID}/video/q0/chunk-0-${RESERVATION_ID}.webm`;

function webmStat(size: number, contentType = 'video/webm') {
  return { size, metaData: { 'content-type': contentType } };
}

function setup(reservation: Record<string, unknown> = {}, snapshotCount = 0) {
  const db = {
    query: jest.fn().mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes('SELECT * FROM media_upload_reservations')) {
        return Promise.resolve({
          rows: [
            {
              id: RESERVATION_ID,
              media_type: 'video',
              minio_path: `s3://interview-platform/${OBJECT_NAME}`,
              ...reservation,
            },
          ],
        });
      }
      if (text.includes("media_type = 'proctor_snapshot'")) {
        return Promise.resolve({ rows: [{ n: snapshotCount }] });
      }
      return Promise.resolve({ rows: [] });
    }),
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
  const uploads = new MediaUploadService(
    db as any,
    {} as any,
    {} as any,
    access as any,
    minio as any,
    presign as any,
  );
  const media = new MediaService(
    db as any,
    access as any,
    minio as any,
    presign as any,
    {} as any,
  );
  return { db, minio, presign, uploads, media };
}

const statusUpdates = (db: { query: jest.Mock }) =>
  db.query.mock.calls.filter(([sql]) =>
    String(sql).includes('UPDATE media_upload_reservations'),
  );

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
    const [sql, params] = statusUpdates(db)[0];
    expect(sql).toContain("status = 'verified'");
    expect(params).toEqual([2_000_000, RESERVATION_ID]);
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
    expect(String(statusUpdates(db)[0][0])).toContain("status = 'failed'");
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
    expect(String(statusUpdates(db)[0][0])).toContain("status = 'failed'");
  });

  it('keeps the reservation retryable on a transient storage error', async () => {
    const { db, minio, uploads } = setup();
    minio.statObject.mockRejectedValue(new Error('ETIMEDOUT'));

    await expect(verify(uploads)).rejects.toThrow('ETIMEDOUT');
    expect(statusUpdates(db)).toHaveLength(0);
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

  const insertedReservation = (db: { query: jest.Mock }) =>
    db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO media_upload_reservations'),
    ) as [string, unknown[]];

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
    const [, params] = insertedReservation(db);
    expect(params[6]).toBe('video/mp4');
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
    expect(String(statusUpdates(db)[0][0])).toContain("status = 'failed'");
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
    expect(db.query).not.toHaveBeenCalled();
  });

  it('registers a segment only after the stored object passes the media policy', async () => {
    const { db, minio, media } = setup();
    minio.statObject.mockResolvedValue(webmStat(MAX_MEDIA_CHUNK_BYTES + 1));
    const path = `s3://interview-platform/sessions/${SESSION_ID}/q0/video-abc.webm`;

    await expect(
      media.createSegment('user-1', SESSION_ID, segment(path) as any),
    ).rejects.toThrow(BadRequestException);
    expect(db.query).not.toHaveBeenCalled();

    minio.statObject.mockResolvedValue(webmStat(1000));
    db.query.mockResolvedValueOnce({ rows: [{ id: 'm-1' }] });
    await expect(
      media.createSegment('user-1', SESSION_ID, segment(path) as any),
    ).resolves.toEqual({ id: 'm-1' });
  });
});
