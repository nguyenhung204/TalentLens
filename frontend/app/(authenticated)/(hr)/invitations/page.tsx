'use client';

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { InvitationsListSection } from '@/features/invitations/invitations-list-section';

export default function InvitationsPage() {
  const { t } = useI18n();
  const { fetchOrgs } = useOrgStore();
  useEffect(() => { void fetchOrgs(); }, [fetchOrgs]);

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">{t('mail.invitation.eyebrow')}</p>
          <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-foreground">{t('mail.invitation.title')}</h1>
          <p className="mt-1 max-w-2xl text-[13px] text-muted">{t('mail.invitation.description')}</p>
        </div>
        <Button asChild><Link href="/candidates">{t('mail.invitation.addCandidates')}</Link></Button>
      </header>
      <Suspense fallback={<Skeleton className="h-32 w-full" />}>
        <InvitationsBody />
      </Suspense>
    </div>
  );
}

function InvitationsBody() {
  const highlight = useSearchParams().get('highlight');
  return <InvitationsListSection highlight={highlight} />;
}
