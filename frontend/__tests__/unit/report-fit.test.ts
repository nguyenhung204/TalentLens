import { describe, expect, it } from 'vitest';
import { fitBandTone, fitLevel } from '@/lib/report-model';
import { localizeValidation, validateEmail } from '@/lib/validators';

describe('fitLevel (role fit band, never a number)', () => {
  it.each([
    [9.4, 'strong'],
    [8, 'strong'],
    [7.9, 'good'],
    [7, 'good'],
    [6.9, 'partial'],
    [5, 'partial'],
    [4.9, 'low'],
    [0, 'low'],
  ])('%s -> %s', (score, level) => {
    expect(fitLevel(score)).toBe(level);
  });

  it('is null while there is no score', () => {
    expect(fitLevel(null)).toBeNull();
    expect(fitLevel(undefined)).toBeNull();
    expect(fitLevel('')).toBeNull();
  });

  it('accepts numeric strings (pg decimals)', () => {
    expect(fitLevel('7.5')).toBe('good');
  });

  it('maps bands to tones', () => {
    expect(fitBandTone('strong')).toBe('good');
    expect(fitBandTone('good')).toBe('good');
    expect(fitBandTone('partial')).toBe('fair');
    expect(fitBandTone('low')).toBe('poor');
    expect(fitBandTone(null)).toBe('neutral');
  });
});

describe('localizeValidation', () => {
  const t = (key: string) => `[${key}]`;

  it('translates known validator messages', () => {
    expect(localizeValidation(t, validateEmail(''))).toBe('[validation.emailRequired]');
    expect(localizeValidation(t, validateEmail('nope'))).toBe('[validation.emailInvalid]');
  });

  it('passes valid input and unknown text through', () => {
    expect(localizeValidation(t, null)).toBeNull();
    expect(localizeValidation(t, 'Something else')).toBe('Something else');
  });
});
