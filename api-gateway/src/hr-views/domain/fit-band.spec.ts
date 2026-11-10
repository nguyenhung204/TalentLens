import { FIT_BANDS, FIT_CUTOFFS, fitBandOf, parseFitList } from './fit-band';
import { fitBandSql } from '../../database/repositories/hr-sql-fragments';

/** Same boundary table as frontend/__tests__/unit/fit-band-parity.test.ts. */
const PARITY: Array<[number | null, string | null]> = [
  [null, null],
  [4.9, 'low'],
  [5, 'partial'],
  [6.9, 'partial'],
  [7, 'good'],
  [7.9, 'good'],
  [8, 'strong'],
  [10, 'strong'],
];

describe('fitBandOf', () => {
  it.each(PARITY)('%p -> %p', (score, band) => {
    expect(fitBandOf(score)).toBe(band);
  });

  it('accepts numeric strings (pg DECIMAL) and rejects garbage', () => {
    expect(fitBandOf('8.5')).toBe('strong');
    expect(fitBandOf('')).toBeNull();
    expect(fitBandOf('abc')).toBeNull();
    expect(fitBandOf(undefined)).toBeNull();
  });

  it('band order is low < partial < good < strong', () => {
    expect(FIT_BANDS).toEqual(['low', 'partial', 'good', 'strong']);
  });

  it('SQL CASE uses the same cut-offs', () => {
    const sql = fitBandSql('x');
    expect(sql).toContain(`x >= ${FIT_CUTOFFS.strong} THEN 'strong'`);
    expect(sql).toContain(`x >= ${FIT_CUTOFFS.good} THEN 'good'`);
    expect(sql).toContain(`x >= ${FIT_CUTOFFS.partial} THEN 'partial'`);
    expect(sql).toContain(`ELSE 'low'`);
  });
});

describe('parseFitList', () => {
  it('splits CSV, whitelists and de-duplicates', () => {
    expect(parseFitList('good, strong,good')).toEqual(['good', 'strong']);
    expect(parseFitList('bogus')).toEqual([]);
    expect(parseFitList('NONE,low')).toEqual(['none', 'low']);
    expect(parseFitList(undefined)).toEqual([]);
    expect(parseFitList('')).toEqual([]);
  });
});
