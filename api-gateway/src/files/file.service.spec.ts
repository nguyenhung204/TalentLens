import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileService } from './file.service';
import { PG_POOL } from './pg.provider';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from './minio.provider';

describe('FileService', () => {
  let service: FileService;
  let mockPool: {
    query: jest.Mock;
    connect: jest.Mock;
  };
  let mockMinioClient: {
    presignedPutObject: jest.Mock;
    presignedGetObject: jest.Mock;
    statObject: jest.Mock;
  };

  beforeEach(async () => {
    mockPool = {
      query: jest.fn(),
      connect: jest.fn(),
    };

    mockMinioClient = {
      presignedPutObject: jest.fn(),
      presignedGetObject: jest.fn(),
      statObject: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FileService,
        { provide: PG_POOL, useValue: mockPool },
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

      const path1 = service.generateMinioPath(userId, fileId);
      const path2 = service.generateMinioPath(userId, fileId);

      expect(path1).toBe(path2);
    });
  });

  describe('generateFullPath', () => {
    it('should include bucket name in s3:// format', () => {
      const userId = 'user-123';
      const fileId = 'file-456';

      const fullPath = service.generateFullPath(userId, fileId);

      expect(fullPath).toBe(
        `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
      );
    });
  });

  describe('generateUploadUrl', () => {
    it('should return presigned URL with file ID and path', async () => {
      const userId = '123e4567-e89b-12d3-a456-426614174000';

      // The presign client is built against MINIO_PUBLIC_HOST, so the host is
      // already browser-facing when it comes back — see minio.provider.ts.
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
      const expectedUrl = 'http://localhost:9000/download-url';

      mockPool.query.mockResolvedValue({
        rows: [
          {
            id: fileId,
            user_id: userId,
            minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
            file_size: 1024,
          },
        ],
      });
      mockMinioClient.statObject.mockResolvedValue({ size: 1024 });
      mockMinioClient.presignedGetObject.mockResolvedValue(expectedUrl);

      const result = await service.generateDownloadUrl(userId, fileId);

      expect(result.download_url).toBe('http://localhost:9000/download-url');
      expect(result.file_id).toBe(fileId);
      expect(result.expires_in_seconds).toBe(900);
    });

    it('should throw NotFoundException when metadata does not exist', async () => {
      mockPool.query.mockResolvedValue({ rows: [] });

      await expect(
        service.generateDownloadUrl('user-123', 'nonexistent-file'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when file does not exist in MinIO', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';

      mockPool.query.mockResolvedValue({
        rows: [
          {
            id: fileId,
            user_id: userId,
            minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
            file_size: 1024,
          },
        ],
      });
      mockMinioClient.statObject.mockRejectedValue({ code: 'NotFound' });

      await expect(
        service.generateDownloadUrl(userId, fileId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should re-throw non-NotFound MinIO errors', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';

      mockPool.query.mockResolvedValue({
        rows: [
          {
            id: fileId,
            user_id: userId,
            minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
            file_size: 1024,
          },
        ],
      });
      mockMinioClient.statObject.mockRejectedValue(
        new Error('Connection refused'),
      );

      await expect(
        service.generateDownloadUrl(userId, fileId),
      ).rejects.toThrow('Connection refused');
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

      mockPool.query.mockResolvedValue({ rows: [expectedRow] });

      const result = await service.confirmUpload(userId, fileId, fileSize);

      expect(result.id).toBe(fileId);
      expect(result.minio_path).toContain(userId);
      expect(result.file_size).toBe(fileSize);
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO cv_documents'),
        [
          fileId,
          userId,
          `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
          fileSize,
        ],
      );
    });
  });

  describe('getFileMetadata', () => {
    it('should return metadata for existing file', async () => {
      const userId = 'user-123';
      const fileId = 'file-456';
      const expectedRow = {
        id: fileId,
        user_id: userId,
        minio_path: `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
        file_size: 1024,
        processing_status: 'pending',
      };

      mockPool.query.mockResolvedValue({ rows: [expectedRow] });

      const result = await service.getFileMetadata(userId, fileId);

      expect(result.id).toBe(fileId);
      expect(result.user_id).toBe(userId);
    });

    it('should throw NotFoundException for non-existent file', async () => {
      mockPool.query.mockResolvedValue({ rows: [] });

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
      message: () =>
        `expected "${received}" to end with "${suffix}"`,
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
