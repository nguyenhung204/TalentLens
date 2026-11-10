import { describe, expect, it } from 'vitest';
import { estimateLabelWidth, fitLabel } from '@/features/dashboard/chart-parts';

// Tester (job 006): pin the per-class widths so the "fits" check in chart-labels.test.tsx is
// not circular (it measures with the same estimator it is testing).
const FONT = 11;
const MAX = 144;

describe('estimateLabelWidth per class (spec 4.4 em table)', () => {
  it('emoji ~1.25em, Han 1em, capitals/digits 0.68em, lowercase 0.55em, space 0.3em', () => {
    expect(estimateLabelWidth('\u{1F642}', FONT)).toBeCloseTo(1.25 * FONT, 5);
    expect(estimateLabelWidth('漢', FONT)).toBeCloseTo(1 * FONT, 5);
    expect(estimateLabelWidth('A', FONT)).toBeCloseTo(0.68 * FONT, 5);
    expect(estimateLabelWidth('7', FONT)).toBeCloseTo(0.68 * FONT, 5);
    expect(estimateLabelWidth('a', FONT)).toBeCloseTo(0.55 * FONT, 5);
    expect(estimateLabelWidth(' ', FONT)).toBeCloseTo(0.3 * FONT, 5);
  });

  it('a joined family emoji is one grapheme (1.25em), not three', () => {
    expect(estimateLabelWidth('\u{1F468}‍\u{1F469}‍\u{1F467}', FONT)).toBeCloseTo(1.25 * FONT, 5);
  });
});

describe('fitLabel keeps visible characters in line with real glyph width', () => {
  const graphemes = (s: string) => Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment).length;
  it('CJK keeps at most 12 characters, emoji at most 9, capitals at most 18', () => {
    expect(graphemes(fitLabel('漢'.repeat(80), MAX, FONT)) - 1).toBeLessThanOrEqual(12);
    expect(graphemes(fitLabel('\u{1F642}'.repeat(60), MAX, FONT)) - 1).toBeLessThanOrEqual(9);
    expect(graphemes(fitLabel('A'.repeat(200), MAX, FONT)) - 1).toBeLessThanOrEqual(18);
  });
  it('but does not over-cut: lowercase keeps at least 20 characters', () => {
    expect(graphemes(fitLabel('a'.repeat(200), MAX, FONT)) - 1).toBeGreaterThanOrEqual(20);
  });
  it('a string exactly at the limit is untouched', () => {
    const exact = 'a'.repeat(Math.floor(MAX / (0.55 * FONT)));
    expect(fitLabel(exact, MAX, FONT)).toBe(exact);
  });
});
