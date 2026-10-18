import { BadRequestException } from '@nestjs/common';
import type { UploadPolicy } from '../files/uploaded-object';

/** Upload kinds the candidate may reserve through `/reserve-chunk`. */
export const CHUNK_MEDIA_TYPES = [
  'video',
  'screen',
  'audio',
  'proctor_snapshot',
] as const;
export type ChunkMediaType = (typeof CHUNK_MEDIA_TYPES)[number];

/** Kinds that are part of the recording manifest (stitched into the PiP). */
export const RECORDING_MEDIA_TYPES: readonly ChunkMediaType[] = [
  'video',
  'screen',
  'audio',
];

/**
 * A 10 s MediaRecorder timeslice at the frontend's bitrates (≤1.5 Mbps video
 * + 64 kbps audio) is ~2 MB; 64 MB leaves ample headroom for bursts while
 * stopping a client from parking arbitrary large objects in the bucket.
 */
export const MAX_MEDIA_CHUNK_BYTES = 64 * 1024 * 1024;

/**
 * Chrome/Firefox record WebM; Safari < 18.4 records only (fragmented) MP4.
 * The server names and verifies the object by the type the client declared.
 */
export const MEDIA_CHUNK_UPLOAD_POLICY: UploadPolicy = {
  label: 'Media chunk',
  maxBytes: MAX_MEDIA_CHUNK_BYTES,
  allowedContentTypes: ['video/webm', 'audio/webm', 'video/mp4', 'audio/mp4'],
};

/** Proctoring evidence: a downscaled (≈320 px) JPEG frame. */
export const MAX_PROCTOR_SNAPSHOT_BYTES = 200 * 1024;
export const MAX_PROCTOR_SNAPSHOTS_PER_SESSION = 20;
export const PROCTOR_SNAPSHOT_UPLOAD_POLICY: UploadPolicy = {
  label: 'Proctoring snapshot',
  maxBytes: MAX_PROCTOR_SNAPSHOT_BYTES,
  allowedContentTypes: ['image/jpeg'],
};

export function normalizeContentType(raw: unknown): string {
  return (typeof raw === 'string' ? raw : '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

export function uploadPolicyFor(mediaType: string): UploadPolicy {
  return mediaType === 'proctor_snapshot'
    ? PROCTOR_SNAPSHOT_UPLOAD_POLICY
    : MEDIA_CHUNK_UPLOAD_POLICY;
}

type ContainerFamily = 'webm' | 'mp4' | 'jpeg';

/** Container family of a (normalized) MIME type; null when unsupported. */
export function containerFamily(contentType: string): ContainerFamily | null {
  switch (normalizeContentType(contentType)) {
    case 'video/webm':
    case 'audio/webm':
      return 'webm';
    case 'video/mp4':
    case 'audio/mp4':
      return 'mp4';
    case 'image/jpeg':
      return 'jpeg';
    default:
      return null;
  }
}

const EXTENSION_BY_FAMILY: Record<ContainerFamily, string> = {
  webm: '.webm',
  mp4: '.mp4',
  jpeg: '.jpg',
};

/** Object-name extension chosen by the server from the declared type. */
export function extensionForContentType(contentType: string): string {
  const family = containerFamily(contentType);
  if (!family) {
    throw new BadRequestException(
      `Unsupported media content type "${contentType}"`,
    );
  }
  return EXTENSION_BY_FAMILY[family];
}

/**
 * Validate a declared content type for a reservation kind and return its
 * normalized form (codec parameters stripped).
 */
export function assertDeclaredContentType(
  mediaType: string,
  declared: string,
): string {
  const normalized = normalizeContentType(declared);
  if (!uploadPolicyFor(mediaType).allowedContentTypes.includes(normalized)) {
    throw new BadRequestException(
      `Unsupported content type "${declared}" for ${mediaType}`,
    );
  }
  return normalized;
}

/**
 * True when the stored object is the same container the client reserved
 * (audio/webm vs video/webm is fine; webm stored under an .mp4 key is not).
 * Legacy reservations without a declared type are accepted.
 */
export function storedTypeMatchesReservation(
  declared: string | null | undefined,
  stored: string,
): boolean {
  if (!declared) return true;
  const want = containerFamily(declared);
  return want !== null && want === containerFamily(stored);
}
