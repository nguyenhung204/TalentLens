import { NotFoundException } from '@nestjs/common';
import { MinioObjectStore } from '../infrastructure/minio-object-store';
import { GetDownloadUrlUseCase } from './get-download-url.use-case';

describe('GetDownloadUrlUseCase', () => {
  let useCase: GetDownloadUrlUseCase;
  let mockCvRepo: { findByIdAndUser: jest.Mock };
  let mockMinioClient: {
    presignedPutObject: jest.Mock;
    presignedGetObject: jest.Mock;
    statObject: jest.Mock;
    removeObject: jest.Mock;
  };

  beforeEach(() => {
    mockCvRepo = { findByIdAndUser: jest.fn() };
    mockMinioClient = {
      presignedPutObject: jest.fn(),
      presignedGetObject: jest.fn(),
      statObject: jest.fn(),
      removeObject: jest.fn().mockResolvedValue(undefined),
    };
    useCase = new GetDownloadUrlUseCase(
      mockCvRepo as any,
      new MinioObjectStore(mockMinioClient as any, mockMinioClient as any),
    );
  });

  describe('generateDownloadUrl', () => {
    it('should return presigned download URL for existing file', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';

      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        user_id: userId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
        file_size: 1024,
      });
      mockMinioClient.statObject.mockResolvedValue({ size: 1024 });
      mockMinioClient.presignedGetObject.mockResolvedValue(
        'http://localhost:9000/download-url',
      );

      const result = await useCase.execute(userId, fileId);

      expect(result.download_url).toBe('http://localhost:9000/download-url');
      expect(result.file_id).toBe(fileId);
      expect(result.expires_in_seconds).toBe(900);
    });

    it('should throw NotFoundException when metadata does not exist', async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue(null);
      await expect(
        useCase.execute('user-123', 'nonexistent-file'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when file does not exist in MinIO', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';
      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        user_id: userId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
        file_size: 1024,
      });
      mockMinioClient.statObject.mockRejectedValue({ code: 'NotFound' });
      await expect(useCase.execute(userId, fileId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should re-throw non-NotFound MinIO errors', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';
      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        user_id: userId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
        file_size: 1024,
      });
      mockMinioClient.statObject.mockRejectedValue(
        new Error('Connection refused'),
      );
      await expect(useCase.execute(userId, fileId)).rejects.toThrow(
        'Connection refused',
      );
    });
  });

  describe('characterization (messages + side-effect order)', () => {
    const userId = 'user-123';
    const fileId = 'file-456';

    it("metadata missing -> NotFoundException('File metadata not found')", async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue(null);
      await expect(useCase.execute(userId, fileId)).rejects.toMatchObject({
        constructor: NotFoundException,
        message: 'File metadata not found',
      });
      expect(mockMinioClient.statObject).not.toHaveBeenCalled();
    });

    it("object missing -> NotFoundException('File does not exist in storage')", async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
      });
      mockMinioClient.statObject.mockRejectedValue({ code: 'NotFound' });
      await expect(useCase.execute(userId, fileId)).rejects.toMatchObject({
        constructor: NotFoundException,
        message: 'File does not exist in storage',
      });
      expect(mockMinioClient.presignedGetObject).not.toHaveBeenCalled();
    });

    it('order is repo lookup -> stat -> presign GET, using the stored object name', async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        minio_path: 'users/other/cvs/legacy.pdf',
      });
      mockMinioClient.statObject.mockResolvedValue({ size: 1 });
      mockMinioClient.presignedGetObject.mockResolvedValue('http://get');

      const result = await useCase.execute(userId, fileId);

      const find = mockCvRepo.findByIdAndUser.mock.invocationCallOrder[0];
      const stat = mockMinioClient.statObject.mock.invocationCallOrder[0];
      const get =
        mockMinioClient.presignedGetObject.mock.invocationCallOrder[0];
      expect(find).toBeLessThan(stat);
      expect(stat).toBeLessThan(get);
      // legacy path without the bucket prefix falls back to the user CV convention
      expect(mockMinioClient.statObject).toHaveBeenCalledWith(
        'interview-platform',
        `users/${userId}/cvs/${fileId}.pdf`,
      );
      expect(mockMinioClient.presignedGetObject).toHaveBeenCalledWith(
        'interview-platform',
        `users/${userId}/cvs/${fileId}.pdf`,
        900,
      );
      expect(result).toEqual({
        download_url: 'http://get',
        file_id: fileId,
        minio_path: 'users/other/cvs/legacy.pdf',
        expires_in_seconds: 900,
      });
    });

    it('a NoSuchKey stat error is NOT treated as missing (legacy behaviour kept)', async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
      });
      mockMinioClient.statObject.mockRejectedValue({ code: 'NoSuchKey' });
      await expect(useCase.execute(userId, fileId)).rejects.toMatchObject({
        code: 'NoSuchKey',
      });
    });
  });
});
