import { BadRequestException, Logger } from '@nestjs/common';
import type { Client as MinioClient } from 'minio';

/**
 * What a browser-uploaded object must look like before we accept it.
 *
 * Presigned PUT URLs cannot carry a size/type policy, so the size and
 * content-type the client *declared* are never trusted; the object actually
 * stored in MinIO is checked on confirm instead.
 */
export interface UploadPolicy {
  /** Human label used in error messages, e.g. "CV". */
  readonly label: string;
  readonly maxBytes: number;
  /** Lower-case MIME types; parameters (";codecs=…") are ignored. */
  readonly allowedContentTypes: readonly string[];
}

export interface UploadedObject {
  readonly size: number;
  readonly contentType: string;
}

export const MAX_CV_UPLOAD_BYTES = 10 * 1024 * 1024; // 10MB
export const CV_UPLOAD_POLICY: UploadPolicy = {
  label: 'CV',
  maxBytes: MAX_CV_UPLOAD_BYTES,
  allowedContentTypes: ['application/pdf'],
};

const logger = new Logger('UploadedObject');

function isNotFound(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'NotFound' || code === 'NoSuchKey';
}

function normalizeContentType(raw: unknown): string {
  return (typeof raw === 'string' ? raw : '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

async function discard(
  minio: MinioClient,
  bucket: string,
  objectName: string,
): Promise<void> {
  try {
    await minio.removeObject(bucket, objectName);
  } catch (error) {
    if (!isNotFound(error)) {
      logger.warn(
        `Could not remove rejected upload ${objectName}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/**
 * Stats the uploaded object and enforces the policy. A missing object is a
 * client error (upload never happened); an oversized, empty or wrongly typed
 * object is deleted and rejected with 400. Other storage errors propagate
 * (transient — the client may retry the confirm).
 */
export async function verifyUploadedObject(
  minio: MinioClient,
  bucket: string,
  objectName: string,
  policy: UploadPolicy,
): Promise<UploadedObject> {
  let stat: Awaited<ReturnType<MinioClient['statObject']>>;
  try {
    stat = await minio.statObject(bucket, objectName);
  } catch (error) {
    if (isNotFound(error)) {
      throw new BadRequestException(
        `${policy.label} upload not found in storage`,
      );
    }
    throw error;
  }

  const size = Number(stat.size);
  const contentType = normalizeContentType(stat.metaData?.['content-type']);
  let rejection: string | null = null;
  if (!Number.isFinite(size) || size <= 0) {
    rejection = `${policy.label} upload is empty`;
  } else if (size > policy.maxBytes) {
    rejection = `${policy.label} upload exceeds the maximum size of ${policy.maxBytes} bytes`;
  } else if (!policy.allowedContentTypes.includes(contentType)) {
    rejection = `${policy.label} upload has unsupported content type "${contentType || 'unknown'}"`;
  }
  if (rejection) {
    await discard(minio, bucket, objectName);
    throw new BadRequestException(rejection);
  }
  return { size, contentType };
}
