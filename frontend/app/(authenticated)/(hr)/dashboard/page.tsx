'use client';

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { Briefcase, Plus } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { CampaignFilter } from '@/components/hr/campaign-filter';
import { ListError, NoOrgEmpty, RefreshError } from '@/components/hr/list-state';
import { useHrDashboard } from '@/features/dashboard/use-hr-dashboard';
import { TodoCards } from '@/features/dashboard/todo-cards';
import { FunnelChart } from '@/features/dashboard/funnel-chart';
import { TrendChart } from '@/features/dashboard/trend-chart';
import { CampaignProgress } from '@/features/dashboard/campaign-progress';

export default function DashboardPage() {
  return (
    <Suspense fallback={<Skeleton className="h-32 w-full" />}>
      <DashboardInner />
    </Suspense>
  );
}

function updatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function DashboardInner() {
  const { t } = useI18n();
  const { currentOrgId, fetchOrgs } = useOrgStore();
  const { campaignId, setCampaign, statsQuery, stats, noCampaigns } = useHrDashboard(currentOrgId);

  useEffect(() => { void fetchOrgs(); }, [fetchOrgs]);

  const createButton = (
    <Button asChild size="sm">
      <Link href="/jobs/new"><Plus size={14} className="mr-1.5" />{t('campaigns.create')}</Link>
    </Button>
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">{t('nav.dashboard')}</p>
          <h1 className="mt-2 text-[28px] font-semibold tracking-tight text-foreground">{t('dashboard.title')}</h1>
        </div>
        <div className="flex items-center gap-3">
          {stats && (
            <span className="text-[12px] text-muted">{t('hrViews.dash.updated', { time: updatedAt(stats.generated_at) })}</span>
          )}
          <CampaignFilter value={campaignId} onChange={setCampaign} />
          {createButton}
        </div>
      </header>

      {!currentOrgId ? (
        <NoOrgEmpty />
      ) : noCampaigns ? (
        <EmptyState
          icon={<Briefcase size={28} />}
          title={t('hrViews.dash.emptyTitle')}
          description={t('dashboard.noActive')}
          action={createButton}
        />
      ) : statsQuery.isError && !stats ? (
        <ListError error={statsQuery.error} onRetry={() => void statsQuery.refetch()} />
      ) : !stats ? (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          {statsQuery.isError && <RefreshError error={statsQuery.error} onRetry={() => void statsQuery.refetch()} />}
          <TodoCards todo={stats.todo} campaignId={campaignId} />
          <section className="grid grid-cols-2 gap-5">
            <FunnelChart funnel={stats.funnel} campaignId={campaignId} />
            <TrendChart trend={stats.trend} />
          </section>
          <CampaignProgress stats={stats} />
        </>
      )}
    </div>
  );
}
