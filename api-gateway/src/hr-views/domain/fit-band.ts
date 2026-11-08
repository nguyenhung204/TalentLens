/**
 * Role-fit band of a 0-10 interview score. Must stay identical to
 * frontend/lib/report-model/fit.ts#fitLevel (both sides test the same
 * boundary table) and to the CASE in database/repositories/hr-sql-fragments.ts.
 */
export type FitBand = 'low' | 'partial' | 'good' | 'strong';
export type FitFilter = FitBand | 'none';

export const FIT_BANDS: readonly FitBand[] = [
  'low',
  'partial',
  'good',
  'strong',
];

/** Lower bound (inclusive) of each band above `low`. */
export const FIT_CUTOFFS = { strong: 8, good: 7, partial: 5 } as const;

export function fitBandOf(
  score: number | string | null | undefined,
): FitBand | null {
  if (score === null || score === undefined || score === '') return null;
  const num = typeof score === 'number' ? score : Number(score);
  if (!Number.isFinite(num)) return null;
  if (num >= FIT_CUTOFFS.strong) return 'strong';
  if (num >= FIT_CUTOFFS.good) return 'good';
  if (num >= FIT_CUTOFFS.partial) return 'partial';
  return 'low';
}

const FIT_FILTER_VALUES: readonly FitFilter[] = [...FIT_BANDS, 'none'];

/** `fit=good,strong` → whitelisted, de-duplicated list; unknown values are dropped. */
export function parseFitList(csv: string | null | undefined): FitFilter[] {
  if (!csv) return [];
  const out: FitFilter[] = [];
  for (const raw of csv.split(',')) {
    const value = raw.trim().toLowerCase() as FitFilter;
    if (FIT_FILTER_VALUES.includes(value) && !out.includes(value)) {
      out.push(value);
    }
  }
  return out;
}
