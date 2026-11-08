import { totalPages } from '../../campaigns/domain/campaign-rules';
import { parseFitList, type FitFilter } from './fit-band';

/** Pure parsing of HR list query strings: whitelists, clamps, defaults. */

export const CANDIDATE_STAGES = [
  'all',
  'invited',
  'started',
  'interviewed',
  'reported',
] as const;
export const INVITE_FILTERS = [
  'none',
  'pending',
  'expiring',
  'in_progress',
  'completed',
  'expired',
  'revoked',
  'sendable',
] as const;
export const MAILED_SCOPES = [
  'all',
  'not_mailed',
  'mailed',
  'expiring',
] as const;
export const CANDIDATE_SORTS = ['recent', 'name', 'fit', 'expiry'] as const;
export const REPORT_SORTS = ['recent', 'fit', 'name'] as const;
export const INTEGRITY_TAGS = ['GREEN', 'YELLOW', 'RED', 'NONE'] as const;
export const DECISIONS = ['none', 'shortlist', 'hold', 'reject'] as const;
export const MAIL_STATUS_FILTERS = [
  'QUEUED',
  'PROCESSING',
  'SENT',
  'DELIVERED',
  'BOUNCED',
  'COMPLAINED',
  'RETRY_WAIT',
  'FAILED',
  'problem',
] as const;

export type CandidateStage = (typeof CANDIDATE_STAGES)[number];
export type InviteFilter = (typeof INVITE_FILTERS)[number];
export type MailedScope = (typeof MAILED_SCOPES)[number];
export type CandidateSort = (typeof CANDIDATE_SORTS)[number];
export type ReportSort = (typeof REPORT_SORTS)[number];
export type IntegrityTag = (typeof INTEGRITY_TAGS)[number];
export type Decision = (typeof DECISIONS)[number];
export type MailStatusFilter = (typeof MAIL_STATUS_FILTERS)[number];

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_QUERY_LENGTH = 100;
/** Highest page served; past the data it is just an empty page, never an OFFSET overflow. */
export const MAX_PAGE = 100_000;

export interface PageRequest {
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
}

function toInt(raw: string | number | undefined | null): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? Math.trunc(value) : null;
}

/** `1 <= page <= MAX_PAGE`, `1 <= pageSize <= max`; non-numbers fall back to the defaults. */
export function clampPage(
  rawPage: string | number | undefined | null,
  rawPageSize: string | number | undefined | null,
  defaults: { pageSize?: number; maxPageSize?: number } = {},
): PageRequest {
  const max = defaults.maxPageSize ?? MAX_PAGE_SIZE;
  const page = Math.min(MAX_PAGE, Math.max(1, toInt(rawPage) ?? 1));
  const size = toInt(rawPageSize) ?? defaults.pageSize ?? DEFAULT_PAGE_SIZE;
  const pageSize = Math.min(max, Math.max(1, size));
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

/** Value when whitelisted, else the fallback. */
export function pickEnum<T extends string, F extends T | null>(
  raw: string | undefined | null,
  allowed: readonly T[],
  fallback: F,
): T | F {
  return raw !== undefined &&
    raw !== null &&
    (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback;
}

/** Trimmed search text, or null when blank. */
export function normalizeQuery(q: string | undefined | null): string | null {
  const trimmed = (q ?? '').trim().slice(0, MAX_QUERY_LENGTH);
  return trimmed.length > 0 ? trimmed : null;
}

export function parseCsv(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function toPaged<T>(
  items: T[],
  total: number,
  page: PageRequest,
): Paged<T> {
  return {
    items,
    total,
    page: page.page,
    pageSize: page.pageSize,
    totalPages: totalPages(total, page.pageSize),
  };
}

export interface RawCandidateFilter {
  q?: string;
  stage?: string;
  invite?: string;
  mailed?: string;
  fit?: string;
  sort?: string;
}

export interface CandidateFilterParts {
  q: string | null;
  stage: CandidateStage;
  invite: InviteFilter | null;
  mailed: MailedScope;
  fit: FitFilter[];
  sort: CandidateSort;
}

export function parseCandidateFilter(
  raw: RawCandidateFilter,
): CandidateFilterParts {
  return {
    q: normalizeQuery(raw.q),
    stage: pickEnum(raw.stage, CANDIDATE_STAGES, 'all'),
    invite: pickEnum(raw.invite, INVITE_FILTERS, null),
    mailed: pickEnum(raw.mailed, MAILED_SCOPES, 'all'),
    fit: parseFitList(raw.fit),
    sort: pickEnum(raw.sort, CANDIDATE_SORTS, 'recent'),
  };
}

export interface RawReportFilter {
  q?: string;
  integrityTag?: string;
  decision?: string;
  reeval?: string;
  fit?: string;
  sort?: string;
}

export interface ReportFilterParts {
  q: string | null;
  integrityTag: IntegrityTag | null;
  decision: Decision | null;
  reeval: boolean;
  fit: FitFilter[];
  sort: ReportSort;
}

export function parseReportFilter(raw: RawReportFilter): ReportFilterParts {
  return {
    q: normalizeQuery(raw.q),
    integrityTag: pickEnum(
      raw.integrityTag?.toUpperCase(),
      INTEGRITY_TAGS,
      null,
    ),
    decision: pickEnum(raw.decision, DECISIONS, null),
    reeval: raw.reeval === 'true',
    fit: parseFitList(raw.fit),
    sort: pickEnum(raw.sort, REPORT_SORTS, 'recent'),
  };
}

export function parseMailStatus(
  raw: string | undefined | null,
): MailStatusFilter | null {
  if (!raw) return null;
  const value = raw === 'problem' ? raw : raw.toUpperCase();
  return pickEnum(value, MAIL_STATUS_FILTERS, null);
}
