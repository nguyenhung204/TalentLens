import { BadRequestException } from '@nestjs/common';
import { MinioObjectStore } from '../infrastructure/minio-object-store';
import { MAX_CV_UPLOAD_BYTES } from '../uploaded-object';
import { ConfirmUploadUseCase } from './confirm-upload.use-case';

const pdfStat = (size: number) => ({
  size,
  metaData: { 'content-type': 'application/pdf' },
});

describe('ConfirmUploadUseCase', () => {
  let useCase: ConfirmUploadUseCase;
  let mockCvRepo: {
    findByIdAndUser: jest.Mock;
    insertUserDocument: jest.Mock;
    insertOrgScopedDocument: jest.Mock;
  };
  let mockMinioClient: {
    presignedPutObject: jest.Mock;
    presignedGetObject: jest.Mock;
    statObject: jest.Mock;
    removeObject: jest.Mock;
  };

  beforeEach(() => {
    mockCvRepo = {
      findByIdAndUser: jest.fn(),
      insertUserDocument: jest.fn(),
      insertOrgScopedDocument: jest.fn(),
    };
    mockMinioClient = {
      presignedPutObject: jest.fn(),
      presignedGetObject: jest.fn(),
      statObject: jest.fn(),
      removeObject: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new ConfirmUploadUseCase(
      mockCvRepo as any,
      new MinioObjectStore(mockMinioClient as any, mockMinioClient as any),
    );
  });

  const confirmUser = (userId: string, fileId: string, declaredSize: number) =>
    useCase.execute({ kind: 'user-cv', userId, fileId, declaredSize });

  describe('confirmUpload (user CV)', () => {
    it('should store file metadata in PostgreSQL', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';
      const fileSize = 2048;
      const expectedRow = {
        id: fileId,
        user_id: userId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
        file_size: fileSize,
        upload_timestamp: new Date().toISOString(),
        processing_status: 'pending',
        structured_data: null,
        created_at: new Date().toISOString(),
      };

      mockCvRepo.insertUserDocument.mockResolvedValue(expectedRow);
      mockMinioClient.statObject.mockResolvedValue(pdfStat(fileSize));

      const result = await confirmUser(userId, fileId, fileSize);

      expect(result.id).toBe(fileId);
      expect(result.minio_path).toContain(userId);
      expect(result.file_size).toBe(fileSize);
      expect(mockCvRepo.insertUserDocument).toHaveBeenCalledWith({
        id: fileId,
        userId,
        minioPath: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
        fileSize,
      });
    });

    it('MinIO verify (stat) runs before the insert', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(10));
      mockCvRepo.insertUserDocument.mockResolvedValue({ id: 'file-456' });
      await confirmUser('user-123', 'file-456', 10);
      expect(
        mockMinioClient.statObject.mock.invocationCallOrder[0],
      ).toBeLessThan(mockCvRepo.insertUserDocument.mock.invocationCallOrder[0]);
    });
  });

  describe('upload verification on confirm', () => {
    const userId = 'user-123';
    const fileId = 'file-456';
    const objectName = `users/${userId}/cvs/${fileId}.pdf`;

    it('persists the size MinIO reports, not the size the client declared', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(4096));
      mockCvRepo.insertUserDocument.mockResolvedValue({ id: fileId });

      await confirmUser(userId, fileId, 1);

      expect(mockMinioClient.statObject).toHaveBeenCalledWith(
        'interview-platform',
        objectName,
      );
      expect(mockCvRepo.insertUserDocument.mock.calls[0][0].fileSize).toBe(
        4096,
      );
    });

    it('rejects and deletes an object larger than 10MB even if the client declared less', async () => {
      mockMinioClient.statObject.mockResolvedValue(
        pdfStat(MAX_CV_UPLOAD_BYTES + 1),
      );

      await expect(confirmUser(userId, fileId, 1024)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockMinioClient.removeObject).toHaveBeenCalledWith(
        'interview-platform',
        objectName,
      );
      expect(mockCvRepo.insertUserDocument).not.toHaveBeenCalled();
    });

    it('accepts an object of exactly 10MB', async () => {
      mockMinioClient.statObject.mockResolvedValue(
        pdfStat(MAX_CV_UPLOAD_BYTES),
      );
      mockCvRepo.insertUserDocument.mockResolvedValue({ id: fileId });

      await expect(confirmUser(userId, fileId, 1)).resolves.toEqual({
        id: fileId,
      });
      expect(mockMinioClient.removeObject).not.toHaveBeenCalled();
    });

    it('rejects and deletes a non-PDF content type', async () => {
      mockMinioClient.statObject.mockResolvedValue({
        size: 2048,
        metaData: { 'content-type': 'text/html' },
      });

      await expect(confirmUser(userId, fileId, 2048)).rejects.toThrow(
        /content type/,
      );
      expect(mockMinioClient.removeObject).toHaveBeenCalled();
    });

    it('rejects and deletes an empty object', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(0));

      await expect(confirmUser(userId, fileId, 10)).rejects.toThrow(/empty/);
      expect(mockMinioClient.removeObject).toHaveBeenCalled();
    });

    it('rejects a confirm for an object that was never uploaded', async () => {
      mockMinioClient.statObject.mockRejectedValue({ code: 'NotFound' });

      await expect(confirmUser(userId, fileId, 10)).rejects.toThrow(
        /not found in storage/,
      );
      expect(mockMinioClient.removeObject).not.toHaveBeenCalled();
      expect(mockCvRepo.insertUserDocument).not.toHaveBeenCalled();
    });

    it('propagates transient storage errors without deleting anything', async () => {
      mockMinioClient.statObject.mockRejectedValue(new Error('ECONNRESET'));

      await expect(confirmUser(userId, fileId, 10)).rejects.toThrow(
        'ECONNRESET',
      );
      expect(mockMinioClient.removeObject).not.toHaveBeenCalled();
    });

    it('ignores content-type parameters', async () => {
      mockMinioClient.statObject.mockResolvedValue({
        size: 10,
        metaData: { 'content-type': 'Application/PDF; charset=binary' },
      });
      mockCvRepo.insertUserDocument.mockResolvedValue({ id: fileId });

      await expect(confirmUser(userId, fileId, 10)).resolves.toBeDefined();
    });
  });

  describe('confirmOrgUpload (org CV)', () => {
    const userId = 'user-123';
    const fileId = 'file-456';

    it('verifies the org object, then inserts with the s3 path and MinIO size', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(777));
      mockCvRepo.insertOrgScopedDocument.mockResolvedValue({ id: fileId });
      await useCase.execute({
        kind: 'org-cv',
        fileId,
        userId,
        organizationId: 'org-1',
        candidateId: 'cand-1',
        fileSize: 1,
        originalFilename: 'cv.pdf',
      });
      expect(mockMinioClient.statObject).toHaveBeenCalledWith(
        'interview-platform',
        `orgs/org-1/candidates/cand-1/cvs/${fileId}.pdf`,
      );
      expect(
        mockMinioClient.statObject.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockCvRepo.insertOrgScopedDocument.mock.invocationCallOrder[0],
      );
      expect(mockCvRepo.insertOrgScopedDocument).toHaveBeenCalledWith({
        id: fileId,
        userId,
        organizationId: 'org-1',
        candidateId: 'cand-1',
        minioPath: `s3://interview-platform/orgs/org-1/candidates/cand-1/cvs/${fileId}.pdf`,
        originalFilename: 'cv.pdf',
        fileSize: 777,
      });
    });

    it('originalFilename defaults to null', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(5));
      mockCvRepo.insertOrgScopedDocument.mockResolvedValue({ id: fileId });
      await useCase.execute({
        kind: 'org-cv',
        fileId,
        userId,
        organizationId: 'org-1',
        candidateId: 'cand-1',
        fileSize: 1,
      });
      expect(
        mockCvRepo.insertOrgScopedDocument.mock.calls[0][0].originalFilename,
      ).toBeNull();
    });

    it('a rejected org object is deleted and never inserted', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(0));
      await expect(
        useCase.execute({
          kind: 'org-cv',
          fileId,
          userId,
          organizationId: 'org-1',
          candidateId: 'cand-1',
          fileSize: 1,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockMinioClient.removeObject).toHaveBeenCalledWith(
        'interview-platform',
        `orgs/org-1/candidates/cand-1/cvs/${fileId}.pdf`,
      );
      expect(mockCvRepo.insertOrgScopedDocument).not.toHaveBeenCalled();
    });
  });
});
