import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileService } from './file.service';
import { CvRepository } from '../database';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from './minio.provider';
import { MAX_CV_UPLOAD_BYTES } from './uploaded-object';

const pdfStat = (size: number) => ({
  size,
  metaData: { 'content-type': 'application/pdf' },
});

describe('FileService', () => {
  let service: FileService;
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

  beforeEach(async () => {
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

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FileService,
        { provide: CvRepository, useValue: mockCvRepo },
        { provide: MINIO_CLIENT, useValue: mockMinioClient },
        { provide: MINIO_PRESIGN_CLIENT, useValue: mockMinioClient },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              if (key === 'MINIO_PUBLIC_HOST') return 'localhost';
              if (key === 'MINIO_PORT') return '9000';
              return undefined;
            },
          },
        },
      ],
    }).compile();

    service = module.get<FileService>(FileService);
  });

  describe('generateMinioPath', () => {
    it('should generate correct path convention', () => {
      const userId = '123e4567-e89b-12d3-a456-426614174000';
      const fileId = '987fcdeb-51a2-43e7-b7a1-123456789abc';
      const path = service.generateMinioPath(userId, fileId);
      expect(path).toBe(`users/${userId}/cvs/${fileId}.pdf`);
    });

    it('should be deterministic - same inputs produce same path', () => {
      const userId = 'user-id-1';
      const fileId = 'file-id-1';
      expect(service.generateMinioPath(userId, fileId)).toBe(
        service.generateMinioPath(userId, fileId),
      );
    });
  });

  describe('generateFullPath', () => {
    it('should include bucket name in s3:// format', () => {
      const userId = 'user-123';
      const fileId = 'file-456';
      expect(service.generateFullPath(userId, fileId)).toBe(
        `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
      );
    });
  });

  describe('generateUploadUrl', () => {
    it('should return presigned URL with file ID and path', async () => {
      const userId = '123e4567-e89b-12d3-a456-426614174000';
      mockMinioClient.presignedPutObject.mockResolvedValue(
        'http://localhost:9000/interview-platform/presigned-url',
      );

      const result = await service.generateUploadUrl(userId);

      expect(result.upload_url).toBe(
        'http://localhost:9000/interview-platform/presigned-url',
      );
      expect(result.file_id).toBeDefined();
      expect(result.minio_path).toContain('s3://interview-platform/users/');
      expect(result.minio_path).toContain(userId);
      expect(result.minio_path).toEndWith('.pdf');
      expect(result.expires_in_seconds).toBe(900);
    });

    it('should call MinIO with 900 second expiry', async () => {
      const userId = 'user-123';
      mockMinioClient.presignedPutObject.mockResolvedValue('http://url');
      await service.generateUploadUrl(userId);
      expect(mockMinioClient.presignedPutObject).toHaveBeenCalledWith(
        'interview-platform',
        expect.stringContaining(`users/${userId}/cvs/`),
        900,
      );
    });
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

      const result = await service.generateDownloadUrl(userId, fileId);

      expect(result.download_url).toBe('http://localhost:9000/download-url');
      expect(result.file_id).toBe(fileId);
      expect(result.expires_in_seconds).toBe(900);
    });

    it('should throw NotFoundException when metadata does not exist', async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue(null);
      await expect(
        service.generateDownloadUrl('user-123', 'nonexistent-file'),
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
      await expect(service.generateDownloadUrl(userId, fileId)).rejects.toThrow(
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
      await expect(service.generateDownloadUrl(userId, fileId)).rejects.toThrow(
        'Connection refused',
      );
    });
  });

  describe('confirmUpload', () => {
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

      const result = await service.confirmUpload(userId, fileId, fileSize);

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
  });

  describe('upload verification on confirm', () => {
    const userId = 'user-123';
    const fileId = 'file-456';
    const objectName = `users/${userId}/cvs/${fileId}.pdf`;

    it('persists the size MinIO reports, not the size the client declared', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(4096));
      mockCvRepo.insertUserDocument.mockResolvedValue({ id: fileId });

      await service.confirmUpload(userId, fileId, 1);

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

      await expect(service.confirmUpload(userId, fileId, 1024)).rejects.toThrow(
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

      await expect(service.confirmUpload(userId, fileId, 1)).resolves.toEqual({
        id: fileId,
      });
      expect(mockMinioClient.removeObject).not.toHaveBeenCalled();
    });

    it('rejects and deletes a non-PDF content type', async () => {
      mockMinioClient.statObject.mockResolvedValue({
        size: 2048,
        metaData: { 'content-type': 'text/html' },
      });

      await expect(service.confirmUpload(userId, fileId, 2048)).rejects.toThrow(
        /content type/,
      );
      expect(mockMinioClient.removeObject).toHaveBeenCalled();
    });

    it('rejects and deletes an empty object', async () => {
      mockMinioClient.statObject.mockResolvedValue(pdfStat(0));

      await expect(service.confirmUpload(userId, fileId, 10)).rejects.toThrow(
        /empty/,
      );
      expect(mockMinioClient.removeObject).toHaveBeenCalled();
    });

    it('rejects a confirm for an object that was never uploaded', async () => {
      mockMinioClient.statObject.mockRejectedValue({ code: 'NotFound' });

      await expect(service.confirmUpload(userId, fileId, 10)).rejects.toThrow(
        /not found in storage/,
      );
      expect(mockMinioClient.removeObject).not.toHaveBeenCalled();
      expect(mockCvRepo.insertUserDocument).not.toHaveBeenCalled();
    });

    it('propagates transient storage errors without deleting anything', async () => {
      mockMinioClient.statObject.mockRejectedValue(new Error('ECONNRESET'));

      await expect(service.confirmUpload(userId, fileId, 10)).rejects.toThrow(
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

      await expect(
        service.confirmUpload(userId, fileId, 10),
      ).resolves.toBeDefined();
    });
  });

  describe('getFileMetadata', () => {
    it('should return metadata for existing file', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';
      mockCvRepo.findByIdAndUser.mockResolvedValue({
        id: fileId,
        user_id: userId,
        file_size: 1024,
      });

      const result = await service.getFileMetadata(userId, fileId);
      expect(result.id).toBe(fileId);
    });

    it('should throw NotFoundException for non-existent file', async () => {
      mockCvRepo.findByIdAndUser.mockResolvedValue(null);
      await expect(
        service.getFileMetadata('user-123', 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});

// Custom jest matcher
expect.extend({
  toEndWith(received: string, suffix: string) {
    const pass = received.endsWith(suffix);
    return {
      message: () => `expected "${received}" to end with "${suffix}"`,
      pass,
    };
  },
});

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace jest {
    interface Matchers<R> {
      toEndWith(suffix: string): R;
    }
  }
}
