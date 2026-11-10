'use client';

import { Suspense } from 'react';
import { useI18n } from '@/lib/i18n';
import { Skeleton } from '@/components/ui/skeleton';
import { ReportsListSection } from '@/features/reports/reports-list-section';

export default function ReportsPage() {
  const { t } = useI18n();
  return (
    <div className="space-y-7">
      <header>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">{t('reports.eyebrow')}</p>
        <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-foreground">{t('reports.title')}</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-muted">{t('reports.description')}</p>
      </header>
      <Suspense fallback={<Skeleton className="h-32 w-full" />}>
        <ReportsListSection />
      </Suspense>
    </div>
  );
}
