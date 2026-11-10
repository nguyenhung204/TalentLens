import {
  clampPage,
  MAX_PAGE,
  normalizeQuery,
  parseCandidateFilter,
  parseCsv,
  parseMailStatus,
  parseReportFilter,
  pickEnum,
  toPaged,
} from './list-filter';

describe('clampPage', () => {
  it('caps page so a huge page number is an empty page, not an OFFSET overflow', () => {
    const huge = clampPage('99999999999999999999999', '100');
    expect(huge.page).toBe(MAX_PAGE);
    expect(Number.isSafeInteger(huge.offset)).toBe(true);
    expect(String(huge.offset)).not.toMatch(/e/);
    expect(clampPage('1000000000000000000', '20').page).toBe(MAX_PAGE);
    expect(clampPage(String(MAX_PAGE), '20').page).toBe(MAX_PAGE);
  });

  it('defaults to page 1 / pageSize 20', () => {
    expect(clampPage(undefined, undefined)).toEqual({
      page: 1,
      pageSize: 20,
      limit: 20,
      offset: 0,
    });
  });

  it('clamps pageSize into 1..100 and page to >= 1', () => {
    expect(clampPage('3', '1000')).toMatchObject({
      page: 3,
      pageSize: 100,
      offset: 200,
    });
    expect(clampPage('0', '0')).toMatchObject({ page: 1, pageSize: 1 });
    expect(clampPage('-4', '-1')).toMatchObject({ page: 1, pageSize: 1 });
    expect(clampPage('abc', 'x')).toMatchObject({ page: 1, pageSize: 20 });
    expect(clampPage('2.7', '10.2')).toMatchObject({ page: 2, pageSize: 10 });
  });

  it('honours a custom default and maximum (campaign groups)', () => {
    expect(
      clampPage(undefined, undefined, { pageSize: 10, maxPageSize: 50 }),
    ).toMatchObject({
      pageSize: 10,
    });
    expect(
      clampPage('1', '80', { pageSize: 10, maxPageSize: 50 }),
    ).toMatchObject({
      pageSize: 50,
    });
  });
});

describe('helpers', () => {
  it('pickEnum whitelists', () => {
    expect(pickEnum('name', ['recent', 'name'] as const, 'recent')).toBe(
      'name',
    );
    expect(pickEnum('DROP', ['recent', 'name'] as const, 'recent')).toBe(
      'recent',
    );
    expect(pickEnum(undefined, ['a'] as const, null)).toBeNull();
  });

  it('normalizeQuery trims and nulls blanks', () => {
    expect(normalizeQuery('  ngu ')).toBe('ngu');
    expect(normalizeQuery('   ')).toBeNull();
    expect(normalizeQuery(undefined)).toBeNull();
  });

  it('parseCsv de-duplicates and drops blanks', () => {
    expect(parseCsv('a, b,,a')).toEqual(['a', 'b']);
    expect(parseCsv(undefined)).toEqual([]);
  });

  it('toPaged computes totalPages; totalPages(0)=0', () => {
    const page = clampPage('999', '50');
    expect(toPaged([], 1200, page)).toEqual({
      items: [],
      total: 1200,
      page: 999,
      pageSize: 50,
      totalPages: 24,
    });
    expect(toPaged([], 0, clampPage(1, 20)).totalPages).toBe(0);
  });
});

describe('parse filters', () => {
  it('candidate filter: defaults and whitelist', () => {
    expect(parseCandidateFilter({})).toEqual({
      q: null,
      stage: 'all',
      invite: null,
      mailed: 'all',
      fit: [],
      sort: 'recent',
    });
    expect(
      parseCandidateFilter({
        stage: 'reported',
        invite: 'sendable',
        mailed: 'not_mailed',
        fit: 'good,bogus',
        sort: 'expiry',
        q: ' a ',
      }),
    ).toEqual({
      q: 'a',
      stage: 'reported',
      invite: 'sendable',
      mailed: 'not_mailed',
      fit: ['good'],
      sort: 'expiry',
    });
    expect(parseCandidateFilter({ stage: 'x', invite: 'y' })).toMatchObject({
      stage: 'all',
      invite: null,
    });
  });

  it('report filter', () => {
    expect(
      parseReportFilter({
        integrityTag: 'red',
        decision: 'none',
        reeval: 'true',
        sort: 'fit',
      }),
    ).toEqual({
      q: null,
      integrityTag: 'RED',
      decision: 'none',
      reeval: true,
      fit: [],
      sort: 'fit',
    });
    expect(
      parseReportFilter({ reeval: 'false', decision: 'maybe' }),
    ).toMatchObject({
      reeval: false,
      decision: null,
    });
  });

  it('mail status accepts problem and upper-cases statuses', () => {
    expect(parseMailStatus('problem')).toBe('problem');
    expect(parseMailStatus('failed')).toBe('FAILED');
    expect(parseMailStatus('nope')).toBeNull();
    expect(parseMailStatus(undefined)).toBeNull();
  });
});
