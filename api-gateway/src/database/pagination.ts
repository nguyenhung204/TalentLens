/** Optional limit/offset as parsed from a query string (NaN when garbage). */
export interface PageQuery {
  limit?: number;
  offset?: number;
}

export interface PageBounds {
  /** Applied when the caller sends no (or an unparsable) limit. */
  readonly defaultLimit: number;
  readonly maxLimit: number;
}

export interface Page {
  readonly limit: number;
  readonly offset: number;
}

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * Turns optional, untrusted page params into a bounded LIMIT/OFFSET pair.
 * Lists keep their plain-array response; callers that send nothing get the
 * newest `defaultLimit` rows, so an unbounded table can no longer be read
 * into memory in one request.
 */
export function resolvePage(page: PageQuery, bounds: PageBounds): Page {
  return {
    limit: clampInt(page.limit, bounds.defaultLimit, 1, bounds.maxLimit),
    offset: clampInt(page.offset, 0, 0, Number.MAX_SAFE_INTEGER),
  };
}

/** Query-string value → number (undefined when absent), for resolvePage. */
export function pageParam(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : Number(raw);
}
