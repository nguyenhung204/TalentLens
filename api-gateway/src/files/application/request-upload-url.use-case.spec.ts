import { MinioObjectStore } from '../infrastructure/minio-object-store';
import { RequestUploadUrlUseCase } from './request-upload-url.use-case';

describe('RequestUploadUrlUseCase', () => {
  let useCase: RequestUploadUrlUseCase;
  let mockMinioClient: {
    presignedPutObject: jest.Mock;
    presignedGetObject: jest.Mock;
    statObject: jest.Mock;
    removeObject: jest.Mock;
  };

  beforeEach(() => {
    mockMinioClient = {
      presignedPutObject: jest.fn(),
      presignedGetObject: jest.fn(),
      statObject: jest.fn(),
      removeObject: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new RequestUploadUrlUseCase(
      new MinioObjectStore(mockMinioClient as any, mockMinioClient as any),
    );
  });

  describe('user CV (generateUploadUrl)', () => {
    it('should return presigned URL with file ID and path', async () => {
      const userId = '123e4567-e89b-12d3-a456-426614174000';
      mockMinioClient.presignedPutObject.mockResolvedValue(
        'http://localhost:9000/interview-platform/presigned-url',
      );

      const result = await useCase.execute({ kind: 'user-cv', userId });

      expect(result.upload_url).toBe(
        'http://localhost:9000/interview-platform/presigned-url',
      );
      expect(result.file_id).toBeDefined();
      expect(result.minio_path).toContain('s3://interview-platform/users/');
      expect(result.minio_path).toContain(userId);
      expect(result.minio_path.endsWith('.pdf')).toBe(true);
      expect(result.expires_in_seconds).toBe(900);
    });

    it('should call MinIO with 900 second expiry', async () => {
      const userId = 'user-123';
      mockMinioClient.presignedPutObject.mockResolvedValue('http://url');
      await useCase.execute({ kind: 'user-cv', userId });
      expect(mockMinioClient.presignedPutObject).toHaveBeenCalledWith(
        'interview-platform',
        expect.stringContaining(`users/${userId}/cvs/`),
        900,
      );
    });

    it('mints a fresh uuid file id per call', async () => {
      mockMinioClient.presignedPutObject.mockResolvedValue('http://url');
      const a = await useCase.execute({ kind: 'user-cv', userId: 'u' });
      const b = await useCase.execute({ kind: 'user-cv', userId: 'u' });
      expect(a.file_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(a.file_id).not.toBe(b.file_id);
      expect(a.minio_path).toBe(
        `s3://interview-platform/users/u/cvs/${a.file_id}.pdf`,
      );
    });
  });

  describe('org CV / import batch (generateOrgUploadUrl, generateImportBatchUploadUrl)', () => {
    it('presign PUT with the same expiry and s3 path', async () => {
      mockMinioClient.presignedPutObject.mockResolvedValue('http://put');
      const org = await useCase.execute({
        kind: 'org-cv',
        organizationId: 'org-1',
        candidateId: 'cand-1',
      });
      expect(org.upload_url).toBe('http://put');
      expect(org.minio_path).toBe(
        `s3://interview-platform/orgs/org-1/candidates/cand-1/cvs/${org.file_id}.pdf`,
      );
      expect(org.expires_in_seconds).toBe(900);

      const batch = await useCase.execute({
        kind: 'import-batch',
        organizationId: 'org-1',
        batchId: 'batch-1',
      });
      expect(batch.minio_path).toBe(
        `s3://interview-platform/orgs/org-1/imports/batch-1/${batch.file_id}.pdf`,
      );
      expect(mockMinioClient.presignedPutObject).toHaveBeenNthCalledWith(
        2,
        'interview-platform',
        `orgs/org-1/imports/batch-1/${batch.file_id}.pdf`,
        900,
      );
    });

    it('propagates a presign failure untouched', async () => {
      mockMinioClient.presignedPutObject.mockRejectedValue(
        new Error('sign failed'),
      );
      await expect(
        useCase.execute({
          kind: 'org-cv',
          organizationId: 'o',
          candidateId: 'c',
        }),
      ).rejects.toThrow('sign failed');
    });
  });
});
