import { resolveAdminPage, toPaginated } from './page';

describe('admin pagination', () => {
  it('defaults to page 1 of 20', () => {
    expect(resolveAdminPage({})).toEqual({ page: 1, pageSize: 20, offset: 0 });
  });

  it('clamps page and pageSize into range', () => {
    expect(resolveAdminPage({ page: 0, pageSize: 500 })).toEqual({
      page: 1,
      pageSize: 100,
      offset: 0,
    });
    expect(resolveAdminPage({ page: '3', pageSize: '20' })).toEqual({
      page: 3,
      pageSize: 20,
      offset: 40,
    });
    expect(resolveAdminPage({ page: 'x', pageSize: -4 }).pageSize).toBe(1);
  });

  it('computes totalPages from total (230 rows, 20 per page -> 12)', () => {
    expect(toPaginated([], 230, 13, 20)).toEqual({
      items: [],
      total: 230,
      page: 13,
      pageSize: 20,
      totalPages: 12,
    });
  });

  it('empty result has 0 pages', () => {
    expect(toPaginated([], 0, 1, 20).totalPages).toBe(0);
  });
});
