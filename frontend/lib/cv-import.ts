/** Shared limits for the bulk CV import flow (campaign wizard + campaign detail). */
export const MAX_BULK_CV_FILES = 30;

/**
 * Import item statuses that are still moving server-side (upload / extraction /
 * analysis). Anything else (needs_review, ready, duplicate, confirmed, failed…)
 * only changes through an explicit recruiter action, so polling can stop.
 */
export const CV_IMPORT_IN_FLIGHT_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'pending_upload',
  'uploading',
  'uploaded',
  'extracting',
  'analyzing',
]);

export function hasInFlightCvImports(items: ReadonlyArray<{ status: string }>): boolean {
  return items.some((item) => CV_IMPORT_IN_FLIGHT_STATUSES.has(item.status));
}

/** Poll cadence for in-flight imports: 3s, backing off to 20s. */
export const CV_IMPORT_POLL_INITIAL_MS = 3_000;
export const CV_IMPORT_POLL_MAX_MS = 20_000;
