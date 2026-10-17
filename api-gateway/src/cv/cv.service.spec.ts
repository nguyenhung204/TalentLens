import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CvService } from './cv.service';
import { FileService } from '../files/file.service';
import { OutboxService } from '../outbox/outbox.service';
import { HrEventsGateway } from '../realtime/hr-events.gateway';

describe('CvService', () => {
  let service: CvService;
  let mockPool: { query: jest.Mock; getClient: jest.Mock };
  let mockFileService: {
    generateUploadUrl: jest.Mock;
    generateFullPath: jest.Mock;
    generateMinioPath: jest.Mock;
    verifyUpload: jest.Mock;
  };
  let mockOutboxService: { publishEvent: jest.Mock };
  let mockClient: { query: jest.Mock; release: jest.Mock };
  let mockCvRepo: {
    updateProcessingStatus: jest.Mock;
    findById: jest.Mock;
    getOwner: jest.Mock;
  };
  let mockHrEventsGateway: { emitCvAnalysisProgress: jest.Mock };

  beforeEach(() => {
    mockClient = {
      query: jest.fn(),
      release: jest.fn(),
    };

    mockPool = {
      query: jest.fn(),
      getClient: jest.fn().mockResolvedValue(mockClient),
    };

    mockFileService = {
      generateUploadUrl: jest.fn(),
      generateFullPath: jest.fn(),
      generateMinioPath: jest.fn(),
      verifyUpload: jest.fn(),
    };

    mockOutboxService = {
      publishEvent: jest.fn(),
    };

    mockHrEventsGateway = {
      emitCvAnalysisProgress: jest.fn(),
    };

    mockCvRepo = {
      updateProcessingStatus: jest.fn(),
      findById: jest.fn(),
      getOwner: jest.fn(),
    };

    service = new CvService(
      mockPool as any,
      mockCvRepo as any,
      mockFileService as unknown as FileService,
      mockOutboxService,
      mockHrEventsGateway as unknown as HrEventsGateway,
    );
  });

  describe('validateUploadRequest', () => {
    it('should accept a valid PDF filename with valid size', () => {
      expect(() =>
        service.validateUploadRequest('resume.pdf', 1024),
      ).not.toThrow();
    });

    it('should accept PDF with mixed case extension', () => {
      expect(() =>
        service.validateUploadRequest('resume.PDF', 1024),
      ).not.toThrow();
    });

    it('should reject non-PDF files', () => {
      expect(() => service.validateUploadRequest('resume.docx', 1024)).toThrow(
        BadRequestException,
      );
    });

    it('should reject files with no extension', () => {
      expect(() => service.validateUploadRequest('resume', 1024)).toThrow(
        BadRequestException,
      );
    });

    it('should reject zero-size files', () => {
      expect(() => service.validateUploadRequest('resume.pdf', 0)).toThrow(
        BadRequestException,
      );
    });

    it('should reject negative-size files', () => {
      expect(() => service.validateUploadRequest('resume.pdf', -1)).toThrow(
        BadRequestException,
      );
    });

    it('should reject files exceeding 10MB', () => {
      const overLimit = 10 * 1024 * 1024 + 1;
      expect(() =>
        service.validateUploadRequest('resume.pdf', overLimit),
      ).toThrow(BadRequestException);
    });

    it('should accept files exactly 10MB', () => {
      const exactLimit = 10 * 1024 * 1024;
      expect(() =>
        service.validateUploadRequest('resume.pdf', exactLimit),
      ).not.toThrow();
    });
  });

  describe('requestUpload', () => {
    it('should generate presigned URL for valid request', async () => {
      mockFileService.generateUploadUrl.mockResolvedValue({
        upload_url: 'https://minio/upload',
        file_id: 'file-123',
        minio_path: 's3://bucket/users/user-1/cvs/file-123.pdf',
        expires_in_seconds: 900,
      });

      const result = await service.requestUpload('user-1', 'resume.pdf', 5000);

      expect(result.upload_url).toBe('https://minio/upload');
      expect(result.file_id).toBe('file-123');
      expect(result.expires_in_seconds).toBe(900);
      expect(mockFileService.generateUploadUrl).toHaveBeenCalledWith('user-1');
    });

    it('should reject non-PDF files', async () => {
      await expect(
        service.requestUpload('user-1', 'resume.docx', 5000),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject oversized files', async () => {
      await expect(
        service.requestUpload('user-1', 'resume.pdf', 11 * 1024 * 1024),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('confirmUpload', () => {
    const userId = 'user-123';
    const fileId = 'file-456';
    const fileSize = 5000;

    beforeEach(() => {
      mockFileService.generateFullPath.mockReturnValue(
        's3://interview-platform/users/user-123/cvs/file-456.pdf',
      );
      mockFileService.verifyUpload.mockResolvedValue({
        size: fileSize,
        contentType: 'application/pdf',
      });
    });

    it('stores and publishes the size MinIO reports, not the declared one', async () => {
      mockFileService.verifyUpload.mockResolvedValue({
        size: 7777,
        contentType: 'application/pdf',
      });
      mockClient.query
        .mockResolvedValueOnce(undefined as any) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: fileId }] } as any) // INSERT
        .mockResolvedValueOnce(undefined as any); // COMMIT

      await service.confirmUpload(userId, fileId, 10);

      expect(mockFileService.verifyUpload).toHaveBeenCalledWith(
        's3://interview-platform/users/user-123/cvs/file-456.pdf',
      );
      expect(mockClient.query.mock.calls[1][1][4]).toBe(7777);
      expect(mockOutboxService.publishEvent.mock.calls[0][1].payload.size).toBe(
        7777,
      );
    });

    it('opens no transaction when the stored object fails verification', async () => {
      mockFileService.verifyUpload.mockRejectedValue(
        new BadRequestException('CV upload exceeds the maximum size'),
      );

      await expect(
        service.confirmUpload(userId, fileId, fileSize),
      ).rejects.toThrow(BadRequestException);
      expect(mockPool.getClient).not.toHaveBeenCalled();
      expect(mockOutboxService.publishEvent).not.toHaveBeenCalled();
    });

    it('should store metadata and write outbox event in a transaction', async () => {
      const mockCvDocument = {
        id: fileId,
        user_id: userId,
        minio_path: 's3://interview-platform/users/user-123/cvs/file-456.pdf',
        file_size: fileSize,
        upload_timestamp: '2024-01-01T00:00:00Z',
        processing_status: 'pending',
        structured_data: null,
        created_at: '2024-01-01T00:00:00Z',
      };

      mockClient.query
        .mockResolvedValueOnce(undefined as any) // BEGIN
        .mockResolvedValueOnce({ rows: [mockCvDocument] } as any) // INSERT
        .mockResolvedValueOnce(undefined as any); // COMMIT

      mockOutboxService.publishEvent.mockResolvedValue('event-id');

      const result = await service.confirmUpload(userId, fileId, fileSize);

      expect(result).toEqual(mockCvDocument);
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          aggregateType: 'cv_document',
          aggregateId: fileId,
          eventType: 'cv.uploaded',
          topic: 'cv.uploaded',
          payload: {
            userId,
            fileId,
            minioPath:
              's3://interview-platform/users/user-123/cvs/file-456.pdf',
            size: fileSize,
          },
        }),
      );
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should rollback transaction on error', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined as any) // BEGIN
        .mockRejectedValueOnce(new Error('DB error')); // INSERT fails

      await expect(
        service.confirmUpload(userId, fileId, fileSize),
      ).rejects.toThrow('DB error');

      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should reject zero-size uploads', async () => {
      await expect(service.confirmUpload(userId, fileId, 0)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should reject oversized uploads', async () => {
      await expect(
        service.confirmUpload(userId, fileId, 11 * 1024 * 1024),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('listCvDocuments', () => {
    it('returns the newest page with a bounded default limit', async () => {
      mockPool.query.mockResolvedValue({ rows: [] } as any);

      await service.listCvDocuments('user-1');

      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('LIMIT $2 OFFSET $3');
      expect(params).toEqual(['user-1', 100, 0]);
    });

    it('honours limit/offset but caps the limit', async () => {
      mockPool.query.mockResolvedValue({ rows: [] } as any);

      await service.listCvDocuments('user-1', { limit: 9999, offset: 40 });

      expect(mockPool.query.mock.calls[0][1]).toEqual(['user-1', 500, 40]);
    });
  });

  describe('getCvDocument', () => {
    it('should return document when found', async () => {
      const mockDoc = {
        id: 'file-1',
        user_id: 'user-1',
        minio_path: 's3://bucket/path',
        file_size: 1000,
        upload_timestamp: '2024-01-01T00:00:00Z',
        processing_status: 'pending',
        structured_data: null,
        created_at: '2024-01-01T00:00:00Z',
      };
      mockPool.query.mockResolvedValue({ rows: [mockDoc] } as any);

      const result = await service.getCvDocument('user-1', 'file-1');
      expect(result).toEqual(mockDoc);
    });

    it('should throw NotFoundException when not found', async () => {
      mockPool.query.mockResolvedValue({ rows: [] } as any);

      await expect(service.getCvDocument('user-1', 'unknown')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('handleCvProcessedEvent', () => {
    it('should update processing_status and structured_data', async () => {
      // cv_import_items lookup misses — the path for a non-imported CV.
      mockPool.query.mockResolvedValue({ rowCount: 0, rows: [] } as any);

      await service.handleCvProcessedEvent({
        userId: 'user-1',
        fileId: 'file-1',
        structuredData: { skills: ['TypeScript'], experience: '5 years' },
      });

      expect(mockCvRepo.updateProcessingStatus).toHaveBeenCalledWith(
        'file-1',
        'processed',
        { skills: ['TypeScript'], experience: '5 years' },
      );
    });

    it('should handle unknown fileId gracefully', async () => {
      // cv_import_items lookup misses
      mockPool.query.mockResolvedValue({ rowCount: 0, rows: [] } as any);

      // Should not throw
      await expect(
        service.handleCvProcessedEvent({
          userId: 'user-1',
          fileId: 'unknown',
          structuredData: { skills: [] },
        }),
      ).resolves.toBeUndefined();
    });
  });
});
