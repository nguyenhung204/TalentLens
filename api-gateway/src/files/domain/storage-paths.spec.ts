import {
  BUCKET_NAME,
  importBatchMinioPath,
  importBatchObjectName,
  objectNameFromMetadata,
  orgCvMinioPath,
  orgCvObjectName,
  PRESIGNED_URL_EXPIRY_SECONDS,
  toMinioPath,
  toObjectName,
  uploadTargetObjectName,
  userCvMinioPath,
  userCvObjectName,
} from './storage-paths';

describe('storage-paths (domain)', () => {
  it('constants match the frozen contract', () => {
    expect(BUCKET_NAME).toBe('interview-platform');
    expect(PRESIGNED_URL_EXPIRY_SECONDS).toBe(900);
  });

  describe('userCvObjectName (generateMinioPath)', () => {
    it('should generate correct path convention', () => {
      const userId = '123e4567-e89b-12d3-a456-426614174000';
      const fileId = '987fcdeb-51a2-43e7-b7a1-123456789abc';
      expect(userCvObjectName(userId, fileId)).toBe(
        `users/${userId}/cvs/${fileId}.pdf`,
      );
    });

    it('should be deterministic - same inputs produce same path', () => {
      expect(userCvObjectName('user-id-1', 'file-id-1')).toBe(
        userCvObjectName('user-id-1', 'file-id-1'),
      );
    });
  });

  describe('userCvMinioPath (generateFullPath)', () => {
    it('should include bucket name in s3:// format', () => {
      expect(userCvMinioPath('user-123', 'file-456')).toBe(
        's3://interview-platform/users/user-123/cvs/file-456.pdf',
      );
    });
  });

  it('path builders: org CV, import batch and s3 variants', () => {
    expect(orgCvObjectName('o', 'c', 'f')).toBe(
      'orgs/o/candidates/c/cvs/f.pdf',
    );
    expect(orgCvMinioPath('o', 'c', 'f')).toBe(
      's3://interview-platform/orgs/o/candidates/c/cvs/f.pdf',
    );
    expect(importBatchObjectName('o', 'b', 'f')).toBe('orgs/o/imports/b/f.pdf');
    expect(importBatchMinioPath('o', 'b', 'f')).toBe(
      's3://interview-platform/orgs/o/imports/b/f.pdf',
    );
    expect(toMinioPath('x/y.pdf')).toBe('s3://interview-platform/x/y.pdf');
  });

  it('uploadTargetObjectName picks the convention per target kind', () => {
    expect(uploadTargetObjectName({ kind: 'user-cv', userId: 'u' }, 'f')).toBe(
      'users/u/cvs/f.pdf',
    );
    expect(
      uploadTargetObjectName(
        { kind: 'org-cv', organizationId: 'o', candidateId: 'c' },
        'f',
      ),
    ).toBe('orgs/o/candidates/c/cvs/f.pdf');
    expect(
      uploadTargetObjectName(
        { kind: 'import-batch', organizationId: 'o', batchId: 'b' },
        'f',
      ),
    ).toBe('orgs/o/imports/b/f.pdf');
  });

  describe('toObjectName', () => {
    it('strips the s3://bucket/ prefix and leaves bare names alone', () => {
      expect(toObjectName('s3://interview-platform/x/y.pdf')).toBe('x/y.pdf');
      expect(toObjectName('x/y.pdf')).toBe('x/y.pdf');
    });

    it('does not strip a different bucket prefix', () => {
      expect(toObjectName('s3://other-bucket/x/y.pdf')).toBe(
        's3://other-bucket/x/y.pdf',
      );
    });
  });

  describe('objectNameFromMetadata', () => {
    it('uses the stored path when it carries the bucket prefix', () => {
      expect(
        objectNameFromMetadata('s3://interview-platform/a/b.pdf', 'u', 'f'),
      ).toBe('a/b.pdf');
    });

    it('falls back to the user CV convention for legacy/empty paths', () => {
      expect(
        objectNameFromMetadata('users/other/cvs/legacy.pdf', 'u', 'f'),
      ).toBe('users/u/cvs/f.pdf');
      expect(objectNameFromMetadata(undefined, 'u', 'f')).toBe(
        'users/u/cvs/f.pdf',
      );
      expect(objectNameFromMetadata(null, 'u', 'f')).toBe('users/u/cvs/f.pdf');
    });
  });
});
