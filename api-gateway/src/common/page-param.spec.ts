import { pageParam } from './page-param';

describe('pageParam', () => {
  it('keeps an absent param absent so the default applies', () => {
    expect(pageParam(undefined)).toBeUndefined();
  });

  it('parses numbers and turns garbage into NaN', () => {
    expect(pageParam('25')).toBe(25);
    expect(pageParam('abc')).toBeNaN();
  });
});
