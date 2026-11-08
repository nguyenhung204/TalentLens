import { describe, expect, it } from 'vitest';
import { fitLevel } from '@/lib/report-model/fit';

/**
 * AC4.7: same boundary table as api-gateway/src/hr-views/domain/fit-band.spec.ts
 * (`fitBandOf`). The server filters/sorts/counts by band in SQL, the client
 * labels bands: both must agree on every cut-off.
 */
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

describe('fit band parity with the gateway', () => {
  it.each(PARITY)('%p -> %p', (score, band) => {
    expect(fitLevel(score)).toBe(band);
  });
});
