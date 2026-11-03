/**
 * Pure object-naming rules for the CV bucket. No framework, no I/O.
 *
 * Conventions (object names are relative to the bucket; "minio paths" carry
 * the `s3://<bucket>/` prefix and are what gets persisted in cv_documents):
 *   users/{userId}/cvs/{fileId}.pdf
 *   orgs/{organizationId}/candidates/{candidateId}/cvs/{fileId}.pdf
 *   orgs/{organizationId}/imports/{batchId}/{fileId}.pdf
 */
export const BUCKET_NAME = 'interview-platform';
export const PRESIGNED_URL_EXPIRY_SECONDS = 900; // 15 minutes

const S3_PREFIX = `s3://${BUCKET_NAME}/`;

export function userCvObjectName(userId: string, fileId: string): string {
  return `users/${userId}/cvs/${fileId}.pdf`;
}

export function orgCvObjectName(
  organizationId: string,
  candidateId: string,
  fileId: string,
): string {
  return `orgs/${organizationId}/candidates/${candidateId}/cvs/${fileId}.pdf`;
}

export function importBatchObjectName(
  organizationId: string,
  batchId: string,
  fileId: string,
): string {
  return `orgs/${organizationId}/imports/${batchId}/${fileId}.pdf`;
}

/** Full `s3://bucket/...` path for an object name. */
export function toMinioPath(objectName: string): string {
  return `${S3_PREFIX}${objectName}`;
}

export function userCvMinioPath(userId: string, fileId: string): string {
  return toMinioPath(userCvObjectName(userId, fileId));
}

export function orgCvMinioPath(
  organizationId: string,
  candidateId: string,
  fileId: string,
): string {
  return toMinioPath(orgCvObjectName(organizationId, candidateId, fileId));
}

export function importBatchMinioPath(
  organizationId: string,
  batchId: string,
  fileId: string,
): string {
  return toMinioPath(importBatchObjectName(organizationId, batchId, fileId));
}

/** Accepts a bare object name or a full `s3://bucket/...` path. */
export function toObjectName(objectNameOrPath: string): string {
  return objectNameOrPath.startsWith(S3_PREFIX)
    ? objectNameOrPath.slice(S3_PREFIX.length)
    : objectNameOrPath;
}

/**
 * Object name for a stored cv_documents row. A path carrying the bucket
 * prefix is authoritative; anything else (legacy rows, empty) falls back to
 * the user CV convention.
 */
export function objectNameFromMetadata(
  minioPath: string | null | undefined,
  userId: string,
  fileId: string,
): string {
  const path = minioPath ?? '';
  if (path.startsWith(S3_PREFIX)) {
    return path.slice(S3_PREFIX.length);
  }
  return userCvObjectName(userId, fileId);
}

/** Where a browser upload is going; decides the object name of a new file. */
export type UploadTarget =
  | { kind: 'user-cv'; userId: string }
  | { kind: 'org-cv'; organizationId: string; candidateId: string }
  | { kind: 'import-batch'; organizationId: string; batchId: string };

export function uploadTargetObjectName(
  target: UploadTarget,
  fileId: string,
): string {
  switch (target.kind) {
    case 'user-cv':
      return userCvObjectName(target.userId, fileId);
    case 'org-cv':
      return orgCvObjectName(target.organizationId, target.candidateId, fileId);
    case 'import-batch':
      return importBatchObjectName(
        target.organizationId,
        target.batchId,
        fileId,
      );
  }
}
