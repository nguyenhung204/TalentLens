'use client';

import Link from 'next/link';
import { ArrowRight, Warning } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { statusLabel } from '@/features/campaigns/status';
import { ManualPicker } from '@/features/mail/bulk/manual-picker';
import { errorMessageKey } from '@/components/hr/list-state';
import type { BulkAudienceState } from '@/features/mail/bulk/use-bulk-audience';
import {
  BULK_MAX_RECIPIENTS,
  BULK_SCOPES,
  type BulkAudience,
  type BulkSkipReason,
} from '@/features/mail/bulk/types';

const SKIP_REASONS: readonly BulkSkipReason[] = [
  'no_invite', 'already_mailed', 'expired', 'revoked', 'not_pending', 'missing_email', 'campaign_closed',
];

function SkippedReasons({ audience, campaignId }: { audience: BulkAudience; campaignId: string }) {
  const { t } = useI18n();
  const reasons = SKIP_REASONS.filter((reason) => audience.skipped[reason] > 0);
  if (reasons.length === 0) return null;
  return (
    <ul className="mt-2 space-y-0.5 text-[12px] text-muted" aria-label={t('hrViews.bulk.skippedTitle')}>
      {reasons.map((reason) => (
        <li key={reason}>
          {t(`hrViews.bulk.skip.${reason}`, { count: audience.skipped[reason] })}
          {reason === 'no_invite' && (
            <Link
              href={`/invitations?campaign=${encodeURIComponent(campaignId)}&invite=none`}
              className="ml-1.5 text-accent underline-offset-2 hover:underline"
            >
              {t('hrViews.bulk.createLinks')}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Step 1 of the bulk drawer: who receives the invitation, counted by the server. */
export function BulkRecipientsStep({ state, onNext }: { state: BulkAudienceState; onNext: () => void }) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const campaigns = campaignsQuery.data?.items ?? [];
  const { audience, audienceQuery, campaignId, mode } = state;
  // `?campaign=` of a deleted campaign: show it as such instead of a blank select.
  const campaignMissing =
    Boolean(campaignId) && campaignsQuery.isSuccess && !campaigns.some((c) => c.id === campaignId);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <label className="text-[13px] font-medium text-foreground">
          {t('hrViews.list.campaign')}
          <select
            value={campaignId}
            onChange={(e) => state.setCampaign(e.target.value)}
            className="field-control mt-1 w-full truncate"
          >
            <option value="">{t('hrViews.bulk.pickCampaign')}</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.status === 'published' ? c.title : `${c.title} · ${statusLabel(t, c.status)}`}
              </option>
            ))}
            {campaignMissing && <option value={campaignId}>{t('hrViews.list.campaignMissing')}</option>}
          </select>
        </label>
        <label className="text-[13px] font-medium text-foreground">
          {t('hrViews.bulk.scope')}
          <select
            value={state.scope}
            onChange={(e) => state.setScope(e.target.value as BulkAudienceState['scope'])}
            className="field-control mt-1 w-full"
          >
            {BULK_SCOPES.map((scope) => (
              <option key={scope} value={scope}>{t(`hrViews.bulk.scope.${scope}`)}</option>
            ))}
          </select>
        </label>
      </div>

      <input
        type="search"
        value={state.search}
        maxLength={100}
        onChange={(e) => state.setSearch(e.target.value)}
        placeholder={t('hrViews.list.search')}
        aria-label={t('hrViews.list.search')}
        className="field-control w-full text-[13px]"
      />

      {!campaignId ? (
        <p className="rounded-lg border border-border bg-surface p-6 text-center text-[13px] text-muted">
          {t('hrViews.bulk.pickCampaignHint')}
        </p>
      ) : (
        <>
          <div className="flex gap-2" role="radiogroup" aria-label={t('hrViews.bulk.mode')}>
            {(['filter', 'manual'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={mode === value}
                onClick={() => state.setMode(value)}
                className={`rounded-md border px-3 py-1 text-[12px] font-medium ${
                  mode === value ? 'border-accent bg-accent text-accent-foreground' : 'border-border text-muted hover:text-foreground'
                }`}
              >
                {value === 'manual'
                  ? t('hrViews.bulk.mode.manual')
                  : audience && !audienceQuery.isFetching
                    ? t('hrViews.bulk.mode.filter', { count: audience.eligible })
                    : t('hrViews.bulk.mode.filterPlain')}
              </button>
            ))}
          </div>

          {mode === 'filter' ? (
            <div className="rounded-lg border border-border bg-surface p-4 text-[13px]" aria-live="polite">
              {audienceQuery.isError ? (
                <div className="flex items-center justify-between gap-2 text-muted">
                  <span title={audienceQuery.error instanceof Error ? audienceQuery.error.message : undefined}>
                    {t(errorMessageKey(audienceQuery.error, 'hrViews.bulk.loadError'))}
                  </span>
                  <Button size="xs" variant="secondary" onClick={() => void audienceQuery.refetch()}>{t('common.retry')}</Button>
                </div>
              ) : !audience ? (
                <p className="text-muted">{t('mailBulk.loading')}</p>
              ) : (
                <>
                  <p className="text-[15px] font-semibold text-foreground">
                    {t('hrViews.bulk.willSend', { count: audience.eligible })}
                  </p>
                  {audience.eligible > BULK_MAX_RECIPIENTS && (
                    <p className="mt-1 flex items-center gap-1.5 text-[12px] text-destructive">
                      <Warning size={14} /> {t('hrViews.bulk.overCap', { max: BULK_MAX_RECIPIENTS })}
                    </p>
                  )}
                  <SkippedReasons audience={audience} campaignId={campaignId} />
                </>
              )}
            </div>
          ) : (
            <ManualPicker
              key={`${campaignId}|${state.scope}|${state.q}`}
              orgId={currentOrgId}
              campaignId={campaignId}
              scope={state.scope}
              q={state.q}
              selected={state.selected}
              onToggle={state.toggle}
            />
          )}
        </>
      )}

      <div className="flex items-center justify-between pt-2">
        <span className="text-[13px] font-medium text-muted">
          {t('hrViews.bulk.recipients', { count: state.recipientCount })}
        </span>
        <Button disabled={!state.canContinue} onClick={onNext}>
          {t('mailBulk.nextContent')} <ArrowRight size={14} className="ml-1.5" />
        </Button>
      </div>
    </div>
  );
}
