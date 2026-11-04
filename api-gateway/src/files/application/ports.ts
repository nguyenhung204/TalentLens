import type { PresignedUrlResponse } from '../interfaces';
import type { UploadPolicy, UploadedObject } from '../uploaded-object';

/**
 * Object storage port the file use-cases depend on (implemented by
 * `infrastructure/minio-object-store.ts`). All names are bucket-relative.
 */
export interface ObjectStorePort {
  /** Presigned PUT for a new object; the response echoes `fileId` and the s3 path. */
  presignUpload(
    fileId: string,
    objectName: string,
  ): Promise<PresignedUrlResponse>;
  /** Presigned GET for an existing object. */
  presignGet(objectName: string): Promise<string>;
  /** `false` only when storage reports the object missing; other errors propagate. */
  exists(objectName: string): Promise<boolean>;
  /** Best-effort delete: a missing object is not an error. */
  remove(objectName: string): Promise<void>;
  /** Stat + policy check of a browser-uploaded object (see `uploaded-object.ts`). */
  verify(objectName: string, policy: UploadPolicy): Promise<UploadedObject>;
}

export const OBJECT_STORE = Symbol('OBJECT_STORE');
