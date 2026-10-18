import { apiFetch, apiJson, apiRequest } from '@/lib/api-client';
import type { ProctorEventBatch } from './types';

function mediaSessionPath(sessionId: string): string {
  return `/media/sessions/${encodeURIComponent(sessionId)}`;
}

/** HTTP failure with the status kept, so the reporter can tell retryable from permanent. */
export class ProctorApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ProctorApiError';
  }
}

/**
 * P3: `POST /media/sessions/:id/proctor-events` (candidate token, ≤ 50 events,
 * idempotent upsert by clientEventId). `keepalive` lets the last batch leave
 * during `pagehide` — the browser caps keepalive bodies at 64 KB.
 */
export async function postProctorEvents(
  sessionId: string,
  batch: ProctorEventBatch,
  options: { keepalive?: boolean } = {},
): Promise<void> {
  let response: Response;
  try {
    response = await apiFetch(`${mediaSessionPath(sessionId)}/proctor-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
      keepalive: options.keepalive === true,
    });
  } catch (error) {
    // Network failure: retryable.
    throw new ProctorApiError(error instanceof Error ? error.message : 'network error', 0);
  }
  if (!response.ok) {
    throw new ProctorApiError(`proctor-events failed (${response.status})`, response.status);
  }
}

export const PROCTOR_SNAPSHOT_MEDIA_TYPE = 'proctor_snapshot';
export const PROCTOR_SNAPSHOT_CONTENT_TYPE = 'image/jpeg';

interface SnapshotReservation {
  reservation_id: string;
  upload_url: string;
  minio_path?: string;
  object_key?: string;
}

/**
 * P2: evidence snapshot (JPEG ≤ 200 KB) through the existing
 * reserve → PUT → verify flow with `media_type = proctor_snapshot`.
 * Returns the object key to attach as `evidenceObjectKey`.
 */
export async function uploadProctorSnapshot(input: {
  sessionId: string;
  questionIndex: number;
  sequence: number;
  blob: Blob;
}): Promise<string> {
  const path = mediaSessionPath(input.sessionId);
  const reservation = await apiJson<SnapshotReservation>(
    `${path}/reserve-chunk`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        media_type: PROCTOR_SNAPSHOT_MEDIA_TYPE,
        question_index: input.questionIndex,
        chunk_index: input.sequence,
        content_type: PROCTOR_SNAPSHOT_CONTENT_TYPE,
      }),
    },
    'Failed to reserve proctor snapshot',
  );
  const put = await fetch(reservation.upload_url, {
    method: 'PUT',
    body: input.blob,
    headers: { 'Content-Type': PROCTOR_SNAPSHOT_CONTENT_TYPE },
  });
  if (!put.ok) throw new ProctorApiError(`snapshot upload failed (${put.status})`, put.status);
  await apiRequest(
    `${path}/verify-chunk`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reservation_id: reservation.reservation_id,
        byte_size: input.blob.size,
      }),
    },
    'Failed to verify proctor snapshot',
  );
  return reservation.object_key ?? reservation.minio_path ?? reservation.reservation_id;
}
