'use client';

import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { statusBadgeVariant, statusLabel } from '@/features/campaigns/status';
import type { CampaignDetail } from '@/features/campaigns/types';
import type { NextStep, NextStepAction } from './validators';

export function JobHeaderSection({
  campaign,
  campaignExpired,
  deletingCampaign,
  onDelete,
  onPublish,
}: {
  campaign: CampaignDetail;
  campaignExpired: boolean;
  deletingCampaign: boolean;
  onDelete: () => void;
  onPublish: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-start justify-between gap-4 pb-6">
      <div>
        <Link
          href="/jobs"
          className="text-[11px] font-medium uppercase tracking-widest text-muted transition-colors hover:text-accent"
        >
          ← {t('campaigns.title')}
        </Link>
        <h1 className="mt-2 text-[20px] font-semibold tracking-tight text-foreground">
          {campaign.title}
        </h1>
        <div className="mt-2 flex items-center gap-2.5">
          <Badge variant={statusBadgeVariant(campaignExpired ? 'expired' : campaign.status)}>
            {statusLabel(t, campaignExpired ? 'expired' : campaign.status)}
          </Badge>
          <span className="font-mono text-[11px] uppercase text-muted">
            {campaign.language_preference}
          </span>
          <span className="text-[12px] text-muted">
            {t('campaigns.expires')}:{' '}
            {campaign.expires_at
              ? new Date(campaign.expires_at).toLocaleString()
              : '-'}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <RowActionsMenu
          ariaLabel={t('common.moreActions')}
          actions={[
            {
              label: deletingCampaign ? t('common.deleting') : t('campaigns.delete'),
              destructive: true,
              disabled: deletingCampaign,
              onSelect: onDelete,
            },
          ]}
        />
        {campaign.status === 'draft' && !campaignExpired && (
          <Button onClick={onPublish}>{t('campaigns.publish')}</Button>
        )}
      </div>
    </div>
  );
}

export function JobNextStepBanner({
  nextStep,
  onRun,
}: {
  nextStep: NextStep;
  onRun: (action: NextStepAction) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="status"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent/5 px-4 py-3"
    >
      <p className="flex items-center gap-2 text-[13px] text-foreground">
        <ArrowRight size={14} weight="bold" className="text-accent" aria-hidden="true" />
        <span className="font-medium">{t('campaigns.nextStepLabel')}:</span>
        <span>{t(nextStep.textKey)}</span>
      </p>
      {nextStep.href ? (
        <Button asChild size="sm">
          <Link href={nextStep.href}>{t(nextStep.btnKey)}</Link>
        </Button>
      ) : (
        <Button size="sm" onClick={() => nextStep.action && onRun(nextStep.action)}>
          {t(nextStep.btnKey)}
        </Button>
      )}
    </div>
  );
}
