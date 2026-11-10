/**
 * Pure mapping between the HR list URLs (`?campaign=&fit=&page=…`) and the
 * `/hr/*` query parameters. Unknown or malformed URL values fall back to the
 * default, so a hand-edited URL never reaches the gateway as a 400.
 */
import type {
  CandidateSort,
  CandidateStage,
  DecisionFilter,
  FitFilter,
  HrQuery,
  IntegrityTag,
  InviteFilter,
  MailedScope,
  ReportSort,
} from '@/features/hr-views/types';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
/** Same page cap as the gateway (`MAX_PAGE`). */
export const MAX_PAGE = 100_000;
export const GROUP_PAGE_SIZE = 10;

export const FIT_FILTERS: readonly FitFilter[] = ['low', 'partial', 'good', 'strong', 'none'];
export const CANDIDATE_STAGES: readonly CandidateStage[] = ['all', 'invited', 'started', 'interviewed', 'reported'];
export const INVITE_FILTERS: readonly InviteFilter[] = [
  'none', 'pending', 'expiring', 'in_progress', 'completed', 'expired', 'revoked', 'sendable',
];
export const MAILED_SCOPES: readonly MailedScope[] = ['all', 'not_mailed', 'mailed', 'expiring'];
export const CANDIDATE_SORTS: readonly CandidateSort[] = ['recent', 'name', 'fit', 'expiry'];
export const REPORT_SORTS: readonly ReportSort[] = ['recent', 'fit', 'name'];
export const INTEGRITY_TAGS: readonly IntegrityTag[] = ['GREEN', 'YELLOW', 'RED', 'NONE'];
export const DECISION_FILTERS: readonly DecisionFilter[] = ['none', 'shortlist', 'hold', 'reject'];
export const MAIL_STATUS_FILTERS = [
  'problem', 'QUEUED', 'PROCESSING', 'RETRY_WAIT', 'SENT', 'DELIVERED', 'FAILED', 'BOUNCED', 'COMPLAINED',
] as const;
export type MailStatusFilter = (typeof MAIL_STATUS_FILTERS)[number];

export type ListView = 'list' | 'group';

export interface ListUrlState {
  campaign: string;
  q: string;
  page: number;
  pageSize: number;
  view: ListView;
  fit: FitFilter[];
  stage: CandidateStage;
  invite: InviteFilter | '';
  mailed: MailedScope;
  decision: DecisionFilter | '';
  tag: IntegrityTag | '';
  reeval: boolean;
  status: MailStatusFilter | '';
  sort: string;
}

interface ReadableParams {
  get(name: string): string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pick<T extends string>(value: string | null, allowed: readonly T[]): T | '' {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : '';
}

function positiveInt(value: string | null, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value === null || !/^\d+$/.test(value)) return fallback;
  const num = Number(value);
  if (num < 1) return fallback;
  return Math.min(num, max);
}

/** CSV of fit bands, whitelisted and de-duplicated in canonical order. */
export function parseFitCsv(value: string | null): FitFilter[] {
  if (!value) return [];
  const wanted = new Set(value.split(',').map((part) => part.trim().toLowerCase()));
  return FIT_FILTERS.filter((fit) => wanted.has(fit));
}

export interface ParseOptions {
  /** View used when the URL has no `view`; a chosen campaign always means `list`. */
  defaultView?: ListView;
  sorts?: readonly string[];
}

export function parseListUrl(params: ReadableParams, options: ParseOptions = {}): ListUrlState {
  const campaignRaw = params.get('campaign') ?? '';
  const campaign = UUID_RE.test(campaignRaw) ? campaignRaw : '';
  const viewRaw = pick(params.get('view'), ['list', 'group'] as const);
  const view: ListView = campaign ? 'list' : viewRaw || options.defaultView || 'list';
  const sorts = options.sorts ?? CANDIDATE_SORTS;
  return {
    campaign,
    q: (params.get('q') ?? '').trim().slice(0, 100),
    page: positiveInt(params.get('page'), 1, MAX_PAGE),
    pageSize: positiveInt(params.get('pageSize'), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
    view,
    fit: parseFitCsv(params.get('fit')),
    stage: pick(params.get('stage'), CANDIDATE_STAGES) || 'all',
    invite: pick(params.get('invite'), INVITE_FILTERS),
    mailed: pick(params.get('mailed'), MAILED_SCOPES) || 'all',
    decision: pick(params.get('decision'), DECISION_FILTERS),
    tag: pick(params.get('tag'), INTEGRITY_TAGS),
    reeval: params.get('reeval') === 'true',
    status: pick(params.get('status'), MAIL_STATUS_FILTERS),
    sort: pick(params.get('sort'), sorts) || sorts[0],
  };
}

function paging(state: ListUrlState): HrQuery {
  return { page: state.page, pageSize: state.pageSize };
}

function fitCsv(state: ListUrlState): string | undefined {
  return state.fit.length ? state.fit.join(',') : undefined;
}

function nonDefault<T extends string>(value: T | '', fallback: string): T | undefined {
  return value && value !== fallback ? value : undefined;
}

/** Filters of the candidate scope, without campaign and paging. */
function candidateFilters(state: ListUrlState): HrQuery {
  return {
    q: state.q || undefined,
    stage: nonDefault(state.stage, 'all'),
    invite: state.invite || undefined,
    mailed: state.invite === 'sendable' ? nonDefault(state.mailed, 'all') : undefined,
    fit: fitCsv(state),
  };
}

function reportFilters(state: ListUrlState): HrQuery {
  return {
    q: state.q || undefined,
    integrityTag: state.tag || undefined,
    decision: state.decision || undefined,
    reeval: state.reeval ? 'true' : undefined,
    fit: fitCsv(state),
  };
}

export function candidateQuery(state: ListUrlState, campaignId = state.campaign): HrQuery {
  return {
    campaign_id: campaignId || undefined,
    ...candidateFilters(state),
    sort: nonDefault(state.sort, 'recent'),
    ...paging(state),
  };
}

export function reportQuery(state: ListUrlState, campaignId = state.campaign): HrQuery {
  return {
    campaign_id: campaignId || undefined,
    ...reportFilters(state),
    sort: nonDefault(state.sort, 'recent'),
    ...paging(state),
  };
}

export function mailQuery(state: ListUrlState): HrQuery {
  return {
    campaign_id: state.campaign || undefined,
    q: state.q || undefined,
    status: state.status || undefined,
    ...paging(state),
  };
}

/** `/hr/campaign-groups` takes the scope's filters but not `campaign_id` or `sort`. */
export function groupQuery(scope: 'candidates' | 'reports', state: ListUrlState): HrQuery {
  const filters = scope === 'candidates' ? candidateFilters(state) : reportFilters(state);
  return { ...filters, page: state.page, pageSize: GROUP_PAGE_SIZE };
}

/** Rows of one campaign inside the grouped view (own pager, never on the URL). */
export function groupRowsQuery(
  scope: 'candidates' | 'reports',
  state: ListUrlState,
  campaignId: string,
  page: number,
): HrQuery {
  const base = scope === 'candidates' ? candidateQuery(state, campaignId) : reportQuery(state, campaignId);
  return { ...base, page, pageSize: GROUP_PAGE_SIZE };
}

export type UrlPatch = Record<string, string | number | boolean | null | undefined>;

/**
 * Next query string after a patch. Empty/false values are removed. Unless
 * `resetPage` is false, any change goes back to page 1 in the same update.
 */
export function applyUrlPatch(current: string, patch: UrlPatch, resetPage = true): string {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '' || value === false) next.delete(key);
    else next.set(key, String(value));
  }
  if (resetPage && !('page' in patch)) next.set('page', '1');
  return next.toString();
}

/** Percentage rounded to an integer; 0 when the denominator is 0. */
export function safePercent(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 100);
}

/** Count of active filters, for the "Xoá lọc" affordance. */
export function hasActiveFilters(state: ListUrlState): boolean {
  return Boolean(
    state.q || state.fit.length || state.stage !== 'all' || state.invite || state.decision
      || state.tag || state.reeval || state.status,
  );
}

/** Keys removed by "Xoá lọc" (campaign and view are kept). */
export const FILTER_KEYS = ['q', 'fit', 'stage', 'invite', 'mailed', 'decision', 'tag', 'reeval', 'status'] as const;
