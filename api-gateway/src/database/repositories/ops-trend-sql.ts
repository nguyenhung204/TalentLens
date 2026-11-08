/**
 * Fixed SQL skeleton for the admin trend charts. Every piece is a constant
 * written in the trend repositories; no caller input is ever spliced in.
 *
 * Parameters: $1 = IANA time zone, $2 = 'hour' | 'day' (from the domain, not
 * from users), $3 = bucket count, $4 = UTC offset label ('+07:00').
 * Buckets are generated on local wall-clock time, so a day bucket is a local
 * day; events are grouped with the same `date_trunc(.. AT TIME ZONE ..)`.
 */
export interface TrendQueryParams {
  timezone: string;
  unit: 'hour' | 'day';
  buckets: number;
  offsetLabel: string;
}

/** One `t` (local bucket start + offset) plus the metric's series. */
export type TrendRow = { t: string } & Record<string, number | string | null>;

/** A grouped CTE: `SELECT <bucket> AS b, <aggregates> FROM <from>, win WHERE ...`. */
export interface TrendCte {
  name: string;
  /** Table expression, e.g. `interview_sessions`. */
  from: string;
  /** timestamptz column the events are bucketed by. */
  tsColumn: string;
  /** Aggregate select list, e.g. `COUNT(*)::int AS n`. */
  aggregates: string;
  /** Extra AND-ed predicate (constant SQL). */
  where?: string;
}

function bucketOf(col: string): string {
  return `date_trunc($2::text, ${col} AT TIME ZONE $1::text)`;
}

export function trendParams(p: TrendQueryParams): unknown[] {
  return [p.timezone, p.unit, p.buckets, p.offsetLabel];
}

/**
 * Builds the zero-filled bucket query. `select` lists the output series as
 * expressions over the CTE aliases (e.g. `COALESCE(created.n, 0)::int AS created`).
 */
export function buildTrendSql(ctes: TrendCte[], select: string[]): string {
  const cteSql = ctes
    .map((c) => {
      const extra = c.where ? ` AND (${c.where})` : '';
      return `${c.name} AS (
  SELECT ${bucketOf(c.tsColumn)} AS b, ${c.aggregates}
  FROM ${c.from}, win
  WHERE ${c.tsColumn} >= win.from_ts${extra}
  GROUP BY 1)`;
    })
    .join(',\n');
  const joins = ctes
    .map((c) => `LEFT JOIN ${c.name} ON ${c.name}.b = s.b`)
    .join('\n');
  return `WITH bounds AS (
  SELECT date_trunc($2::text, NOW() AT TIME ZONE $1::text) AS last_local),
series AS (
  SELECT generate_series(
    last_local - ($3::int - 1) * ('1 ' || $2::text)::interval,
    last_local,
    ('1 ' || $2::text)::interval) AS b
  FROM bounds),
win AS (SELECT MIN(b) AT TIME ZONE $1::text AS from_ts FROM series),
${cteSql}
SELECT to_char(s.b, 'YYYY-MM-DD"T"HH24:MI:SS') || $4::text AS t,
  ${select.join(',\n  ')}
FROM series s
${joins}
ORDER BY s.b`;
}
