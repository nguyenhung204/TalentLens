import type { ProctorEventDto } from '../dto';

/** Bucket that holds candidate-reserved proctor snapshots (JPEG evidence). */
export const PROCTOR_EVIDENCE_BUCKET = 'interview-platform';
/** Evidence URLs are short-lived: HR opens them from a live report page. */
export const EVIDENCE_URL_EXPIRY_SECONDS = 300;
/** Rows written per session in a sliding 10 s window (≈ 3 full batches). */
export const MAX_PROCTOR_ROWS_PER_10S = 150;
/** Hard ceiling of distinct events per session; extra new ids are dropped. */
export const MAX_PROCTOR_EVENTS_PER_SESSION = 2000;
export const MAX_PROCTOR_META_BYTES = 2048;
/** Rows the HR read model loads at most (ordered on the recording timeline). */
export const MAX_PROCTOR_READ_EVENTS = 5000;
export const CAPTURE_FLAG_PATTERN = /^[a-z][a-z0-9_]{2,47}$/;

/** Same clientEventId twice in one batch: keep the latest, merge the end. */
export function dedupeBatch(events: ProctorEventDto[]): ProctorEventDto[] {
  const byId = new Map<string, ProctorEventDto>();
  for (const event of events) {
    const prior = byId.get(event.clientEventId);
    byId.set(
      event.clientEventId,
      prior
        ? {
            ...prior,
            ...event,
            endedAtMs: event.endedAtMs ?? prior.endedAtMs,
            evidenceObjectKey:
              event.evidenceObjectKey ?? prior.evidenceObjectKey,
            meta: { ...(prior.meta ?? {}), ...(event.meta ?? {}) },
          }
        : event,
    );
  }
  return [...byId.values()];
}

export function toIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
