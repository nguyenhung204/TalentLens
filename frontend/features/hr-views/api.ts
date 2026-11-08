import { apiJson } from '@/lib/api-client';
import type { MailDelivery } from '@/features/mail/types';
import type {
  CampaignGroup,
  GroupScope,
  HrCandidateRow,
  HrMailRow,
  HrPage,
  HrQuery,
  HrReportRow,
  HrStats,
} from './types';

/**
 * Query string for `/hr/*`. The gateway rejects unknown keys and validates
 * every declared one, so empty values are left out instead of sent blank.
 */
export function hrQueryString(organizationId: string, params: HrQuery): string {
  const query = new URLSearchParams({ organization_id: organizationId });
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    query.set(key, String(value));
  }
  return query.toString();
}

export function listHrCandidates(organizationId: string, params: HrQuery) {
  return apiJson<HrPage<HrCandidateRow>>(
    `/hr/candidates?${hrQueryString(organizationId, params)}`,
    undefined,
    'Failed to load candidates',
  );
}

export function listHrReports(organizationId: string, params: HrQuery) {
  return apiJson<HrPage<HrReportRow>>(
    `/hr/reports?${hrQueryString(organizationId, params)}`,
    undefined,
    'Failed to load reports',
  );
}

export function listHrMail(organizationId: string, params: HrQuery) {
  return apiJson<HrPage<HrMailRow>>(
    `/hr/mail?${hrQueryString(organizationId, params)}`,
    undefined,
    'Failed to load mail deliveries',
  );
}

export function listCampaignGroups(organizationId: string, scope: GroupScope, params: HrQuery) {
  return apiJson<HrPage<CampaignGroup>>(
    `/hr/campaign-groups?${hrQueryString(organizationId, { scope, ...params })}`,
    undefined,
    'Failed to load campaign groups',
  );
}

/** One delivery with its body, for the preview (`/hr/mail` rows leave the body out). */
export function getMailDelivery(id: string) {
  return apiJson<MailDelivery>(`/mail/${encodeURIComponent(id)}`, undefined, 'Failed to load mail');
}

export function getHrStats(organizationId: string, params: { campaign_id?: string; tz?: string } = {}) {
  return apiJson<HrStats>(
    `/hr/stats?${hrQueryString(organizationId, params)}`,
    undefined,
    'Failed to load HR stats',
  );
}
