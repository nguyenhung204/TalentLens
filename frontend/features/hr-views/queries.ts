'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  getHrStats,
  listCampaignGroups,
  listHrCandidates,
  listHrMail,
  listHrReports,
} from './api';
import type { GroupScope, HrQuery } from './types';

/** Every key starts with 'hr', so one `invalidateQueries({ queryKey: hrKeys.all })` refreshes all HR views. */
export const hrKeys = {
  all: ['hr'] as const,
  candidates: (org: string, params: HrQuery) => ['hr', 'candidates', org, params] as const,
  reports: (org: string, params: HrQuery) => ['hr', 'reports', org, params] as const,
  mail: (org: string, params: HrQuery) => ['hr', 'mail', org, params] as const,
  groups: (org: string, scope: GroupScope, params: HrQuery) => ['hr', 'groups', org, scope, params] as const,
  stats: (org: string, campaignId: string, tz: string) => ['hr', 'stats', org, campaignId, tz] as const,
};

interface ListQueryOptions {
  enabled?: boolean;
  refetchInterval?: number | false;
}

export function useHrCandidatesQuery(
  orgId: string | null | undefined,
  params: HrQuery,
  options: ListQueryOptions = {},
) {
  return useQuery({
    queryKey: hrKeys.candidates(orgId ?? '', params),
    queryFn: () => listHrCandidates(orgId as string, params),
    enabled: Boolean(orgId) && options.enabled !== false,
    placeholderData: keepPreviousData,
  });
}

export function useHrReportsQuery(
  orgId: string | null | undefined,
  params: HrQuery,
  options: ListQueryOptions = {},
) {
  return useQuery({
    queryKey: hrKeys.reports(orgId ?? '', params),
    queryFn: () => listHrReports(orgId as string, params),
    enabled: Boolean(orgId) && options.enabled !== false,
    placeholderData: keepPreviousData,
  });
}

export function useHrMailQuery(
  orgId: string | null | undefined,
  params: HrQuery,
  options: ListQueryOptions = {},
) {
  return useQuery({
    queryKey: hrKeys.mail(orgId ?? '', params),
    queryFn: () => listHrMail(orgId as string, params),
    enabled: Boolean(orgId) && options.enabled !== false,
    placeholderData: keepPreviousData,
    refetchInterval: options.refetchInterval,
  });
}

export function useCampaignGroupsQuery(
  orgId: string | null | undefined,
  scope: GroupScope,
  params: HrQuery,
  options: ListQueryOptions = {},
) {
  return useQuery({
    queryKey: hrKeys.groups(orgId ?? '', scope, params),
    queryFn: () => listCampaignGroups(orgId as string, scope, params),
    enabled: Boolean(orgId) && options.enabled !== false,
    placeholderData: keepPreviousData,
  });
}

/**
 * One count for a chip or a card: the `total` of the list it opens with
 * pageSize 1 (cheap, and equal to that list by construction). Undefined while
 * loading, so the label never shows a stale or zero number.
 */
export function useHrCandidateCount(orgId: string | null | undefined, filter: HrQuery): number | undefined {
  const query = useHrCandidatesQuery(orgId, { ...filter, page: 1, pageSize: 1 });
  return query.isPlaceholderData ? undefined : query.data?.total;
}

export function useHrReportCount(orgId: string | null | undefined, filter: HrQuery): number | undefined {
  const query = useHrReportsQuery(orgId, { ...filter, page: 1, pageSize: 1 });
  return query.isPlaceholderData ? undefined : query.data?.total;
}

/** The viewer's IANA zone, so the trend buckets follow their calendar day. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

export function useHrStatsQuery(
  orgId: string | null | undefined,
  campaignId: string,
  options: ListQueryOptions = {},
) {
  const tz = viewerTimeZone();
  return useQuery({
    queryKey: hrKeys.stats(orgId ?? '', campaignId, tz),
    queryFn: () => getHrStats(orgId as string, { campaign_id: campaignId || undefined, tz: tz || undefined }),
    enabled: Boolean(orgId) && options.enabled !== false,
    refetchInterval: options.refetchInterval,
  });
}
