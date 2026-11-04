import { BadRequestException } from '@nestjs/common';
import { CV_UPLOAD_POLICY } from '../uploaded-object';
import { MinioObjectStore } from './minio-object-store';

const pdfStat = (size: number) => ({
  size,
  metaData: { 'content-type': 'application/pdf' },
});

describe('MinioObjectStore', () => {
  let store: MinioObjectStore;
  let internal: { statObject: jest.Mock; removeObject: jest.Mock };
  let presign: { presignedPutObject: jest.Mock; presignedGetObject: jest.Mock };

  beforeEach(() => {
    internal = {
      statObject: jest.fn(),
      removeObject: jest.fn().mockResolvedValue(undefined),
    };
    presign = {
      presignedPutObject: jest.fn(),
      presignedGetObject: jest.fn(),
    };
    store = new MinioObjectStore(internal as any, presign as any);
  });

  it('presignUpload: signs a PUT on the presign client and echoes the s3 path', async () => {
    presign.presignedPutObject.mockResolvedValue('http://put');
    await expect(store.presignUpload('fid', 'a/b.pdf')).resolves.toEqual({
      upload_url: 'http://put',
      file_id: 'fid',
      minio_path: 's3://interview-platform/a/b.pdf',
      expires_in_seconds: 900,
    });
    expect(presign.presignedPutObject).toHaveBeenCalledWith(
      'interview-platform',
      'a/b.pdf',
      900,
    );
  });

  it('presignGet (generatePresignedGet): presigns the bare object name with 900s expiry', async () => {
    presign.presignedGetObject.mockResolvedValue('http://get');
    await expect(store.presignGet('a/b.pdf')).resolves.toBe('http://get');
    expect(presign.presignedGetObject).toHaveBeenCalledWith(
      'interview-platform',
      'a/b.pdf',
      900,
    );
  });

  describe('exists', () => {
    it('true when stat succeeds (internal client)', async () => {
      internal.statObject.mockResolvedValue({ size: 1 });
      await expect(store.exists('a/b.pdf')).resolves.toBe(true);
      expect(internal.statObject).toHaveBeenCalledWith(
        'interview-platform',
        'a/b.pdf',
      );
    });

    it('false only on code NotFound; other errors propagate', async () => {
      internal.statObject.mockRejectedValueOnce({ code: 'NotFound' });
      await expect(store.exists('a/b.pdf')).resolves.toBe(false);
      internal.statObject.mockRejectedValueOnce(
        new Error('Connection refused'),
      );
      await expect(store.exists('a/b.pdf')).rejects.toThrow(
        'Connection refused',
      );
    });
  });

  it('remove (deleteObject): swallows NotFound, rethrows others', async () => {
    await store.remove('x/y.pdf');
    expect(internal.removeObject).toHaveBeenCalledWith(
      'interview-platform',
      'x/y.pdf',
    );
    internal.removeObject.mockRejectedValueOnce({ code: 'NotFound' });
    await expect(store.remove('x/y.pdf')).resolves.toBeUndefined();
    internal.removeObject.mockRejectedValueOnce(new Error('boom'));
    await expect(store.remove('x/y.pdf')).rejects.toThrow('boom');
  });

  describe('verify (verifyUpload)', () => {
    it('returns the real size/content type of an acceptable object', async () => {
      internal.statObject.mockResolvedValue(pdfStat(3));
      await expect(store.verify('x/y.pdf', CV_UPLOAD_POLICY)).resolves.toEqual({
        size: 3,
        contentType: 'application/pdf',
      });
      expect(internal.statObject).toHaveBeenCalledWith(
        'interview-platform',
        'x/y.pdf',
      );
    });

    it('rejects with 400 and discards an object violating the policy', async () => {
      internal.statObject.mockResolvedValue(pdfStat(0));
      await expect(store.verify('x/y.pdf', CV_UPLOAD_POLICY)).rejects.toThrow(
        BadRequestException,
      );
      expect(internal.removeObject).toHaveBeenCalledWith(
        'interview-platform',
        'x/y.pdf',
      );
    });
  });
});
