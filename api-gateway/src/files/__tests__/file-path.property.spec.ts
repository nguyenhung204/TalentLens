import * as fc from 'fast-check';
import { FileService } from '../file.service';

/**
 * Property 18: File Storage Path Convention
 *
 * For any userId and fileId, the generated MinIO storage path SHALL match the pattern
 * `s3://bucket/users/{userId}/cvs/{fileId}.pdf` where userId and fileId are the exact
 * values provided. The path generation function SHALL be deterministic — the same inputs
 * always produce the same path.
 *
 * **Validates: Requirements 15.4**
 */
describe('Property 18: File Storage Path Convention', () => {
  let fileService: FileService;

  beforeEach(() => {
    // FileService path methods are pure — no DB or MinIO needed
    fileService = new FileService(
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
    );
  });

  // --- Custom Arbitraries for userId/fileId pairs ---

  /** Generates UUID-format userId strings */
  const userIdArb = fc.uuid();

  /** Generates UUID-format fileId strings */
  const fileIdArb = fc.uuid();

  // --- Property Tests ---

  it('generateFullPath SHALL match s3://interview-platform/users/{userId}/cvs/{fileId}.pdf', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path = fileService.generateFullPath(userId, fileId);
        const expected = `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`;
        expect(path).toBe(expected);
      }),
      { numRuns: 500 },
    );
  });

  it('generateMinioPath SHALL match users/{userId}/cvs/{fileId}.pdf', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path = fileService.generateMinioPath(userId, fileId);
        const expected = `users/${userId}/cvs/${fileId}.pdf`;
        expect(path).toBe(expected);
      }),
      { numRuns: 500 },
    );
  });

  it('generateFullPath SHALL be deterministic (same inputs produce same output)', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path1 = fileService.generateFullPath(userId, fileId);
        const path2 = fileService.generateFullPath(userId, fileId);
        expect(path1).toBe(path2);
      }),
      { numRuns: 500 },
    );
  });

  it('generateMinioPath SHALL be deterministic (same inputs produce same output)', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path1 = fileService.generateMinioPath(userId, fileId);
        const path2 = fileService.generateMinioPath(userId, fileId);
        expect(path1).toBe(path2);
      }),
      { numRuns: 500 },
    );
  });

  it('generateFullPath SHALL contain the exact userId and fileId provided', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path = fileService.generateFullPath(userId, fileId);
        expect(path).toContain(userId);
        expect(path).toContain(fileId);
      }),
      { numRuns: 500 },
    );
  });

  it('generateFullPath SHALL always end with .pdf extension', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path = fileService.generateFullPath(userId, fileId);
        expect(path).toMatch(/\.pdf$/);
      }),
      { numRuns: 500 },
    );
  });

  it('generateFullPath SHALL always start with s3://interview-platform/ prefix', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const path = fileService.generateFullPath(userId, fileId);
        expect(path).toMatch(/^s3:\/\/interview-platform\//);
      }),
      { numRuns: 500 },
    );
  });

  it('generateFullPath SHALL equal s3://interview-platform/ + generateMinioPath', () => {
    fc.assert(
      fc.property(userIdArb, fileIdArb, (userId, fileId) => {
        const fullPath = fileService.generateFullPath(userId, fileId);
        const minioPath = fileService.generateMinioPath(userId, fileId);
        expect(fullPath).toBe(`s3://interview-platform/${minioPath}`);
      }),
      { numRuns: 500 },
    );
  });
});
