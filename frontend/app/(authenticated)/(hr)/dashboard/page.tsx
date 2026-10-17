'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Briefcase, EnvelopeSimple, UserCircle, WarningCircle } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { useCandidatesQuery } from '@/hooks/queries/use-candidates';
import { listMail } from '@/features/mail/api';
import type { MailDelivery } from '@/features/mail/types';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

const metricCards = [
  { key: 'candidates', label: 'Candidates', icon: UserCircle },
  { key: 'campaigns', label: 'Active campaigns', icon: Briefcase },
  { key: 'pending', label: 'Invitations waiting', icon: EnvelopeSimple },
  { key: 'attention', label: 'Needs attention', icon: WarningCircle },
] as const;

export default function DashboardPage() {
  const { t } = useI18n();
  const { currentOrgId, fetchOrgs } = useOrgStore();
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const [mailRows, setMailRows] = useState<MailDelivery[]>([]);

  useEffect(() => { void fetchOrgs(); }, [fetchOrgs]);
  useEffect(() => {
    let active = true;
    void listMail()
      .then((rows) => { if (active) setMailRows(rows); })
      .catch(() => { if (active) setMailRows([]); });
    return () => { active = false; };
  }, []);

  const campaigns = campaignsQuery.data?.items ?? [];
  const candidates = candidatesQuery.data ?? [];
  const activeCampaigns = campaigns.filter((campaign) =>
    ['published', 'active'].includes(campaign.status),
  ).length;
  const pendingInvites = candidates.filter((candidate) =>
    ['invited', 'pending'].includes(candidate.status),
  ).length;
  const needsAttention = candidates.filter((candidate) =>
    ['failed', 'expired', 'needs_review'].includes(candidate.status),
  ).length;
  const sentMail = mailRows.filter((row) => ['SENT', 'DELIVERED'].includes(row.status)).length;
  const failedMail = mailRows.filter((row) => ['FAILED', 'BOUNCED', 'COMPLAINED'].includes(row.status)).length;
  const completionRate = candidates.length
    ? Math.round((candidates.filter((candidate) => candidate.session_id).length / candidates.length) * 100)
    : 0;
  const values = useMemo(
    () => ({ candidates: candidates.length, campaigns: activeCampaigns, pending: pendingInvites, attention: needsAttention + failedMail }),
    [candidates.length, activeCampaigns, pendingInvites, needsAttention, failedMail],
  );
  const loading = campaignsQuery.isPending || candidatesQuery.isPending;

  return (
    <div className="space-y-8">
      <header>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">{t('nav.dashboard')}</p>
        <h1 className="mt-2 text-[28px] font-semibold tracking-tight text-foreground">Your hiring desk</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-muted">
          A concise view of candidates, open roles, interview readiness, and delivery work waiting for your team.
        </p>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Hiring overview">
        {metricCards.map(({ key, label, icon: Icon }) => (
          <Card key={key} className="relative overflow-hidden">
            <Icon size={22} weight="duotone" className="absolute right-5 top-5 text-accent/70" aria-hidden="true" />
            <p className="text-[12px] font-medium text-muted">{label}</p>
            {loading ? <Skeleton className="mt-3 h-8 w-14" /> : <p className="mt-3 text-3xl font-semibold tabular-nums text-foreground">{values[key]}</p>}
          </Card>
        ))}
      </section>

      <section className="grid gap-3 sm:grid-cols-2" aria-label="Mail delivery overview">
        <Card>
          <p className="text-[12px] font-medium text-muted">Mail sent successfully</p>
          <p className="mt-3 text-3xl font-semibold tabular-nums text-foreground">{sentMail}</p>
          <Link href="/mail" className="mt-3 inline-flex text-[12px] font-medium text-accent hover:underline">Open Mail</Link>
        </Card>
        <Card>
          <p className="text-[12px] font-medium text-muted">Mail errors</p>
          <p className="mt-3 text-3xl font-semibold tabular-nums text-foreground">{failedMail}</p>
          <Link href="/mail?status=FAILED" className="mt-3 inline-flex text-[12px] font-medium text-accent hover:underline">Review delivery errors</Link>
        </Card>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1.25fr_0.75fr]">
        <Card>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-[15px] font-semibold text-foreground">Interview progress</h2>
              <p className="mt-1 text-[13px] text-muted">Candidates with an interview session created.</p>
            </div>
            <Badge variant={completionRate >= 70 ? 'success' : 'warning'}>{completionRate}% complete</Badge>
          </div>
          <div className="mt-6 h-2 overflow-hidden rounded-full bg-surface-raised">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${completionRate}%` }} />
          </div>
          <div className="mt-3 flex justify-between text-[12px] text-muted">
            <span>{candidates.filter((candidate) => candidate.session_id).length} started</span>
            <span>{candidates.length} total candidates</span>
          </div>
        </Card>

        <Card>
          <h2 className="text-[15px] font-semibold text-foreground">Quick actions</h2>
          <div className="mt-4 divide-y divide-border-subtle">
            <Link href="/jobs/new" className="flex items-center justify-between py-3 text-[13px] font-medium text-foreground hover:text-accent">
              Create a campaign <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <Link href="/candidates" className="flex items-center justify-between py-3 text-[13px] font-medium text-foreground hover:text-accent">
              Review candidates <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <Link href="/invitations" className="flex items-center justify-between py-3 text-[13px] font-medium text-foreground hover:text-accent">
              Manage invitations <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </div>
        </Card>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-[15px] font-semibold text-foreground">Active campaigns</h2>
            <p className="mt-1 text-[13px] text-muted">Campaigns currently receiving candidates.</p>
          </div>
          <Link href="/jobs" className="text-[12px] font-medium text-accent hover:underline">View all campaigns</Link>
        </div>
        <div className="divide-y divide-border rounded-lg border border-border bg-surface">
          {campaigns.filter((campaign) => ['published', 'active'].includes(campaign.status)).slice(0, 5).map((campaign) => (
            <Link key={campaign.id} href={`/jobs/${campaign.id}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised">
              <span className="min-w-0 truncate text-[13px] font-medium text-foreground">{campaign.title}</span>
              <span className="shrink-0 text-[12px] text-muted">{campaign.expires_at ? `Closes ${new Date(campaign.expires_at).toLocaleDateString()}` : 'Open-ended'}</span>
            </Link>
          ))}
          {!loading && campaigns.filter((campaign) => ['published', 'active'].includes(campaign.status)).length === 0 && (
            <p className="px-5 py-8 text-center text-[13px] text-muted">No active campaigns yet. Create one to start building your pipeline.</p>
          )}
        </div>
      </section>
    </div>
  );
}
