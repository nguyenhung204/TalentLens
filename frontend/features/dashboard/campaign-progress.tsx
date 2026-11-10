'use client';

import Link from 'next/link';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/lib/i18n';
import type { HrStats } from '@/features/hr-views/types';
import { funnelHref, type FunnelStage } from './funnel-chart';
import { FitDistributionChart } from './fit-distribution-chart';

const DAY_MS = 86_400_000;

/** Whole days left before `expiresAt`, from the server's `generated_at`; null = open-ended. */
export function daysLeft(expiresAt: string | null, now: string): number | null {
  if (!expiresAt) return null;
  const diff = new Date(expiresAt).getTime() - new Date(now).getTime();
  return Number.isFinite(diff) ? Math.max(0, Math.ceil(diff / DAY_MS)) : null;
}

const COLUMNS: ReadonlyArray<{ key: 'candidates' | 'invited' | 'interviewed' | 'reported'; stage: FunnelStage }> = [
  { key: 'candidates', stage: 'candidates' },
  { key: 'invited', stage: 'invited' },
  { key: 'interviewed', stage: 'interviewed' },
  { key: 'reported', stage: 'reported' },
];

/** Open campaigns (≤ 6, soonest deadline first): funnel counts + fit band mix. */
export function CampaignProgress({ stats }: { stats: HrStats }) {
  const { t } = useI18n();
  const { campaigns } = stats;

  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-foreground">{t('hrViews.dash.progress')}</h2>
          <p className="mt-1 text-[12px] text-muted">{t('hrViews.dash.openCount', { count: stats.open_campaigns })}</p>
        </div>
        <Link href="/jobs" className="text-[12px] font-medium text-accent hover:underline">{t('dashboard.viewAll')}</Link>
      </div>

      {campaigns.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-muted">{t('dashboard.noActive')}</p>
      ) : (
        <>
          <table className="mt-4 w-full table-fixed text-[13px]">
            <thead>
              <tr className="border-b border-border text-left text-[12px] text-muted">
                <th scope="col" className="w-[34%] py-2 font-medium">{t('hrViews.list.campaign')}</th>
                <th scope="col" className="py-2 font-medium">{t('hrViews.dash.deadline')}</th>
                {COLUMNS.map((col) => (
                  <th key={col.key} scope="col" className="py-2 text-right font-medium">{t(`hrViews.dash.col.${col.key}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {campaigns.map((c) => {
                const days = daysLeft(c.expires_at, stats.generated_at);
                return (
                  <tr key={c.campaign_id}>
                    <td className="py-2.5">
                      <Link href={`/jobs/${encodeURIComponent(c.campaign_id)}`} className="block truncate font-medium text-foreground hover:text-accent" title={c.title}>
                        {c.title}
                      </Link>
                    </td>
                    <td className="py-2.5 text-muted">
                      {days === null ? t('dashboard.openEnded') : t('hrViews.dash.daysLeft', { count: days })}
                    </td>
                    {COLUMNS.map((col) => (
                      <td key={col.key} className="py-2.5 text-right tabular-nums">
                        <Link href={funnelHref(col.stage, c.campaign_id)} className="text-foreground hover:text-accent hover:underline">
                          {c[col.key]}
                        </Link>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <FitDistributionChart campaigns={campaigns} />
        </>
      )}
    </Card>
  );
}
