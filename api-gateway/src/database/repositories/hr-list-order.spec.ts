import { DatabaseService } from '../database.service';
import type {
  CandidateSortKey,
  HrCandidateFilter,
  HrReportFilter,
  ReportSortKey,
} from '../types/hr-views.types';
import { HrCandidateQueryRepository } from './hr-candidate-query.repository';
import { HrMailQueryRepository } from './hr-mail-query.repository';
import { HrReportQueryRepository } from './hr-report-query.repository';

/**
 * I4: every paged ORDER BY must end with a unique key, otherwise OFFSET pages
 * can overlap or skip rows when the leading sort key ties (the PG walk in
 * hr-views.pg-spec only catches this when PostgreSQL happens to reorder ties).
 */
function orderByOf(sql: string): string {
  // The outer, paged ORDER BY (LATERAL subqueries use ORDER BY ... LIMIT 1).
  const matches = [
    ...sql.matchAll(
      /ORDER BY\s+((?:(?!ORDER BY)[\s\S])+?)\s+LIMIT \$\d+ OFFSET/g,
    ),
  ];
  if (matches.length === 0) throw new Error(`no paged ORDER BY in: ${sql}`);
  return matches[matches.length - 1][1].trim();
}

function lastKey(order: string): string {
  const parts = order.split(',').map((p) => p.trim());
  return parts[parts.length - 1].replace(/\s+(ASC|DESC)$/i, '');
}

describe('HR list ORDER BY tiebreakers (I4)', () => {
  const query = jest.fn();
  const db = { query } as unknown as DatabaseService;
  const bounds = { limit: 20, offset: 40 };

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [{ n: 0 }] });
  });

  const pagedSql = (): string => {
    const sqls = (query.mock.calls as Array<[string, unknown[]]>).map(
      (c) => c[0],
    );
    const paged = sqls.filter((s) => /OFFSET \$\d+/.test(s));
    expect(paged).toHaveLength(1);
    return paged[0];
  };

  const candidateFilter = (sort: CandidateSortKey): HrCandidateFilter => ({
    organizationId: 'org',
    campaignId: null,
    q: null,
    stage: 'all',
    invite: null,
    mailed: 'all',
    fit: [],
    sort,
    now: new Date('2026-11-08T00:00:00Z'),
  });

  const reportFilter = (sort: ReportSortKey): HrReportFilter => ({
    organizationId: 'org',
    campaignId: null,
    q: null,
    integrityTag: null,
    decision: null,
    reeval: false,
    fit: [],
    sort,
  });

  it.each<CandidateSortKey>(['recent', 'name', 'fit', 'expiry'])(
    'candidates sort=%s ends with cc.id',
    async (sort) => {
      await new HrCandidateQueryRepository(db).listPage(
        candidateFilter(sort),
        bounds,
      );
      expect(lastKey(orderByOf(pagedSql()))).toBe('cc.id');
    },
  );

  it.each<ReportSortKey>(['recent', 'fit', 'name'])(
    'reports sort=%s ends with s.id',
    async (sort) => {
      await new HrReportQueryRepository(db).listPage(
        reportFilter(sort),
        bounds,
      );
      expect(lastKey(orderByOf(pagedSql()))).toBe('s.id');
    },
  );

  it('mail ends with d.id', async () => {
    await new HrMailQueryRepository(db).listPage(
      { organizationId: 'org', campaignId: null, q: null, status: null },
      bounds,
    );
    expect(lastKey(orderByOf(pagedSql()))).toBe('d.id');
  });

  it('campaign groups (candidates + reports) end with g.campaign_id', async () => {
    await new HrCandidateQueryRepository(db).countByCampaign(
      candidateFilter('recent'),
      bounds,
    );
    expect(lastKey(orderByOf(pagedSql()))).toBe('g.campaign_id');

    query.mockClear();
    await new HrReportQueryRepository(db).countByCampaign(
      reportFilter('recent'),
      bounds,
    );
    expect(lastKey(orderByOf(pagedSql()))).toBe('g.campaign_id');
  });

  it('LIMIT/OFFSET are the two last bound values', async () => {
    await new HrCandidateQueryRepository(db).listPage(
      candidateFilter('recent'),
      bounds,
    );
    const calls = query.mock.calls as Array<[string, unknown[]]>;
    const call = calls.find((c) => /OFFSET \$\d+/.test(c[0]));
    if (!call) throw new Error('no paged query');
    expect(call[1].slice(-2)).toEqual([20, 40]);
  });
});
