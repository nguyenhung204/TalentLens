import { describe, expect, it } from 'vitest';
import {
  applyUrlPatch,
  candidateQuery,
  groupQuery,
  groupRowsQuery,
  hasActiveFilters,
  mailQuery,
  MAX_PAGE,
  parseFitCsv,
  parseListUrl,
  reportQuery,
  safePercent,
  REPORT_SORTS,
} from '@/lib/hr-list-params';
import { hrQueryString } from '@/features/hr-views/api';

const A1 = '11111111-2222-4333-8444-555555555555';
const parse = (qs: string, opts = {}) => parseListUrl(new URLSearchParams(qs), opts);

describe('parseListUrl', () => {
  it('falls back to defaults for missing or malformed values', () => {
    const s = parse('page=abc&pageSize=-3&stage=bogus&invite=x&fit=bogus&sort=evil&campaign=not-a-uuid&tag=PINK');
    expect(s).toMatchObject({
      campaign: '', page: 1, pageSize: 20, stage: 'all', invite: '', fit: [], sort: 'recent', tag: '', view: 'list',
    });
  });

  it('clamps pageSize to 100 and keeps a valid campaign', () => {
    const s = parse(`campaign=${A1}&pageSize=1000&page=3`);
    expect(s).toMatchObject({ campaign: A1, pageSize: 100, page: 3 });
  });

  it('defaults to group view without a campaign and forces list with one', () => {
    expect(parse('', { defaultView: 'group' }).view).toBe('group');
    expect(parse('view=list', { defaultView: 'group' }).view).toBe('list');
    expect(parse(`campaign=${A1}&view=group`, { defaultView: 'group' }).view).toBe('list');
  });

  it('whitelists the sort per list', () => {
    expect(parse('sort=expiry', { sorts: REPORT_SORTS }).sort).toBe('recent');
    expect(parse('sort=expiry').sort).toBe('expiry');
  });

  it('parses the fit CSV in canonical order without duplicates', () => {
    expect(parseFitCsv('strong,good,strong,BOGUS,none')).toEqual(['good', 'strong', 'none']);
    expect(parseFitCsv(null)).toEqual([]);
  });

  it('trims q and caps it at 100 characters', () => {
    expect(parse(`q=${encodeURIComponent('  ngu  ')}`).q).toBe('ngu');
    expect(parse(`q=${'a'.repeat(150)}`).q).toHaveLength(100);
  });
});

describe('API query builders', () => {
  it('AC4.1: candidates URL maps to the exact /hr/candidates query', () => {
    const s = parse(`campaign=${A1}&fit=strong&page=2`);
    expect(hrQueryString('org-1', candidateQuery(s))).toBe(
      `organization_id=org-1&campaign_id=${A1}&fit=strong&page=2&pageSize=20`,
    );
  });

  it('drops default and empty values', () => {
    const s = parse('stage=all&sort=recent&q=');
    expect(hrQueryString('o', candidateQuery(s))).toBe('organization_id=o&page=1&pageSize=20');
  });

  it('sends mailed only together with invite=sendable', () => {
    expect(candidateQuery(parse('mailed=not_mailed')).mailed).toBeUndefined();
    expect(candidateQuery(parse('invite=sendable&mailed=not_mailed')).mailed).toBe('not_mailed');
  });

  it('maps report filters (tag → integrityTag, reeval, decision)', () => {
    const q = reportQuery(parse('tag=RED&reeval=true&decision=none&fit=good,strong&sort=fit'));
    expect(q).toMatchObject({ integrityTag: 'RED', reeval: 'true', decision: 'none', fit: 'good,strong', sort: 'fit' });
  });

  it('mail query keeps status=problem', () => {
    expect(mailQuery(parse(`status=problem&campaign=${A1}`))).toMatchObject({ status: 'problem', campaign_id: A1 });
    expect(mailQuery(parse('status=bogus')).status).toBeUndefined();
  });

  it('group headers never send campaign_id or sort and use 10 per page', () => {
    const q = groupQuery('candidates', parse('invite=expiring&sort=name&page=2'));
    expect(q).toEqual({ q: undefined, stage: undefined, invite: 'expiring', mailed: undefined, fit: undefined, page: 2, pageSize: 10 });
    const r = groupQuery('reports', parse('decision=none'));
    expect(r).not.toHaveProperty('campaign_id');
    expect(r).toMatchObject({ decision: 'none', pageSize: 10 });
  });

  it('group rows add the campaign and their own page', () => {
    expect(groupRowsQuery('reports', parse('decision=none&page=4'), A1, 2)).toMatchObject({
      campaign_id: A1, decision: 'none', page: 2, pageSize: 10,
    });
  });
});

describe('applyUrlPatch', () => {
  it('AC4.2: a filter change goes back to page 1', () => {
    expect(applyUrlPatch('page=3&fit=good', { fit: 'strong' })).toBe('page=1&fit=strong');
  });

  it('keeps the page when asked or when the patch sets it', () => {
    expect(applyUrlPatch('page=3', { page: 4 })).toBe('page=4');
    expect(applyUrlPatch('page=3&q=a', { q: 'b' }, false)).toBe('page=3&q=b');
  });

  it('removes empty, null and false values and keeps unrelated keys', () => {
    expect(applyUrlPatch('tab=history&q=a&reeval=true', { q: '', reeval: false })).toBe('tab=history&page=1');
  });
});

describe('safePercent', () => {
  it('returns 0 when the denominator is 0', () => {
    expect(safePercent(5, 0)).toBe(0);
    expect(safePercent(0, 0)).toBe(0);
    expect(safePercent(1, 3)).toBe(33);
    expect(safePercent(130, 300)).toBe(43);
  });
});

describe('page cap and active filters', () => {
  it("caps a huge page at the gateway's MAX_PAGE", () => {
    expect(parseListUrl(new URLSearchParams('page=99999999999999999999')).page).toBe(MAX_PAGE);
    expect(parseListUrl(new URLSearchParams(`page=${MAX_PAGE}`)).page).toBe(MAX_PAGE);
  });

  it('hasActiveFilters: campaign/view/page/sort are not filters; q, fit, stage, invite… are', () => {
    const base = parseListUrl(new URLSearchParams('campaign=11111111-2222-4333-8444-555555555555&view=list&page=3&sort=name'));
    expect(hasActiveFilters(base)).toBe(false);
    for (const qs of ['q=an', 'fit=strong', 'stage=reported', 'invite=none', 'decision=none', 'tag=RED', 'reeval=true', 'status=problem']) {
      expect(hasActiveFilters(parseListUrl(new URLSearchParams(qs)))).toBe(true);
    }
  });
});
