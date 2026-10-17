import { pageParam, resolvePage } from './pagination';

const BOUNDS = { defaultLimit: 100, maxLimit: 500 };

describe('resolvePage', () => {
  it('applies the default limit and offset 0 when nothing is sent', () => {
    expect(resolvePage({}, BOUNDS)).toEqual({ limit: 100, offset: 0 });
  });

  it('caps the limit at maxLimit and floors it at 1', () => {
    expect(resolvePage({ limit: 10_000 }, BOUNDS).limit).toBe(500);
    expect(resolvePage({ limit: 0 }, BOUNDS).limit).toBe(1);
    expect(resolvePage({ limit: -5 }, BOUNDS).limit).toBe(1);
  });

  it('falls back to defaults for unparsable values', () => {
    expect(resolvePage({ limit: NaN, offset: NaN }, BOUNDS)).toEqual({
      limit: 100,
      offset: 0,
    });
  });

  it('never yields a negative or fractional offset', () => {
    expect(resolvePage({ offset: -10 }, BOUNDS).offset).toBe(0);
    expect(resolvePage({ offset: 20.7 }, BOUNDS).offset).toBe(20);
  });
});

describe('pageParam', () => {
  it('keeps an absent param absent so the default applies', () => {
    expect(pageParam(undefined)).toBeUndefined();
  });

  it('parses numbers and turns garbage into NaN', () => {
    expect(pageParam('25')).toBe(25);
    expect(pageParam('abc')).toBeNaN();
  });
});
