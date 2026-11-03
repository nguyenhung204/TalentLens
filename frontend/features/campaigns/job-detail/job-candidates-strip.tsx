'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

export function JobCandidatesStrip({
  campaignId,
  candidateCount,
}: {
  campaignId: string;
  candidateCount: number;
}) {
  const { t } = useI18n();
  return (
    <section className="border-t border-border py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
            {t('campaigns.candidates')}
          </h2>
          <p className="mt-1.5 text-[14px] text-foreground">
            {t('campaigns.candidatesSummary').replace('{count}', String(candidateCount))}
          </p>
          <p className="mt-0.5 text-[12px] text-muted">
            {t('campaigns.candidatesManageHint')}
          </p>
        </div>
        <Button asChild className="shrink-0">
          <Link href={`/candidates?campaign=${campaignId}`}>{t('campaigns.openCandidates')}</Link>
        </Button>
      </div>
    </section>
  );
}
