'use client';

import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { statusLabel } from '@/features/campaigns/status';

/**
 * Campaign picker for HR lists. A campaign id on the URL that is not in the
 * org's list (deleted, or beyond the 500 picker cap) is kept and labelled.
 */
export function CampaignFilter({ value, onChange }: { value: string; onChange: (campaignId: string) => void }) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const campaigns = campaignsQuery.data?.items ?? [];
  const missing = Boolean(value) && campaignsQuery.isSuccess && !campaigns.some((c) => c.id === value);

  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={t('hrViews.list.campaign')}
      className="field-control w-60 max-w-full truncate"
    >
      <option value="">{t('hrViews.list.allCampaigns')}</option>
      {missing && <option value={value}>{t('hrViews.list.campaignMissing')}</option>}
      {campaigns.map((c) => (
        <option key={c.id} value={c.id}>
          {c.status === 'published' ? c.title : `${c.title} · ${statusLabel(t, c.status)}`}
        </option>
      ))}
    </select>
  );
}
