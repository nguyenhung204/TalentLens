'use client';

import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { sendInvitationEmail } from '@/features/candidates/api';
import { getCampaignMailSnapshot } from '@/features/mail/api';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import {
  useCandidatesQuery,
  useGenerateInviteMutation,
  useRevokeInviteMutation,
} from '@/hooks/queries/use-candidates';
import { useOrgStore } from '@/stores/org-store';
import { useI18n } from '@/lib/i18n';
import { ArrowSquareOut, EnvelopeSimple, PaperPlaneTilt, Prohibit } from '@phosphor-icons/react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState, useRef } from 'react';

function inviteVariant(status: string): BadgeVariant {
  if (['used', 'completed'].includes(status)) return 'success';
  if (['expired', 'revoked'].includes(status)) return 'destructive';
  if (['pending', 'in_progress'].includes(status)) return 'warning';
  return 'neutral';
}

function formatStatus(status: string): string {
  return status.replaceAll('_', ' ').toLowerCase();
}

export default function InvitationsPage() {
  const { t } = useI18n();
  const { currentOrgId, fetchOrgs } = useOrgStore();
  const router = useRouter();
  const searchParams = useSearchParams();
  const highlightId = searchParams.get('highlight');
  const highlightedRowRef = useRef<HTMLTableRowElement>(null);

  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const generateInvite = useGenerateInviteMutation(currentOrgId);
  const revokeInvite = useRevokeInviteMutation(currentOrgId);
  const candidates = candidatesQuery.data ?? [];
  const campaignById = useMemo(
    () => new Map((campaignsQuery.data?.items ?? []).map((campaign) => [campaign.id, campaign.title])),
    [campaignsQuery.data],
  );
  const [loadingId, setLoadingId] = useState<string | null>(null);

  useEffect(() => { void fetchOrgs(); }, [fetchOrgs]);

  useEffect(() => {
    if (highlightId && highlightedRowRef.current) {
      highlightedRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightId, candidates.length]);

  async function handleGenerate(candidate: (typeof candidates)[number]) {
    try {
      const invite = await generateInvite.mutateAsync({
        campaignId: candidate.campaign_id,
        candidateId: candidate.candidate_id,
        expiresAt: candidate.campaign_expires_at,
      });
      await handleSendFlow(invite.inviteId, candidate.campaign_id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('mail.invitation.failedCreate'), 'error');
    }
  }

  /**
   * Send flow:
   *  - Campaign has mail template → send immediately, no modal
   *  - No template yet → redirect to /mail/new to set one up first
   */
  async function handleSendFlow(inviteId: string, campaignId: string) {
    setLoadingId(inviteId);
    try {
      const campaignMail = await getCampaignMailSnapshot(campaignId);

      if (!campaignMail) {
        router.push(`/mail/new?campaignId=${encodeURIComponent(campaignId)}`);
        return;
      }

      await sendInvitationEmail(inviteId, {
        subject: campaignMail.content_snapshot.subject,
        body: campaignMail.content_snapshot.body,
      });
      showToast(t('mail.invitation.queued'), 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('mail.invitation.failedQueue'), 'error');
    } finally {
      setLoadingId(null);
    }
  }

  async function handleRevoke(token: string) {
    const ok = await confirmModal({
      title: t('mail.invitation.revokeConfirm'),
      description: t('mail.invitation.revokeHint'),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await revokeInvite.mutateAsync(token);
      showToast(t('mail.invitation.revoked'), 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('mail.invitation.failedRevoke'), 'error');
    }
  }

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

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          [t('mail.invitation.totalLinks'), candidates.filter((c) => Boolean(c.invite_token)).length],
          [t('mail.invitation.waiting'), candidates.filter((c) => c.invite_status?.toLowerCase() === 'pending').length],
          [t('mail.invitation.used'), candidates.filter((c) => c.invite_token && c.session_id).length],
        ].map(([label, value]) => (
          <Card key={label as string}>
            <p className="text-[12px] text-muted">{label}</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{value}</p>
          </Card>
        ))}
      </div>

      {candidates.length === 0 ? (
        <EmptyState
          icon={<PaperPlaneTilt size={30} />}
          title={t('mail.invitation.emptyTitle')}
          description={t('mail.invitation.emptyDescription')}
          action={
            <Button asChild variant="secondary">
              <Link href="/candidates">{t('mail.invitation.openCandidates')}</Link>
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full min-w-[940px] text-left text-[13px]">
            <thead className="border-b border-border bg-surface-raised text-[11px] font-semibold uppercase tracking-wider text-muted">
              <tr>
                <th className="px-5 py-3">{t('mail.invitation.candidate')}</th>
                <th className="px-5 py-3">{t('mail.invitation.job')}</th>
                <th className="px-5 py-3">{t('mail.invitation.linkStatus')}</th>
                <th className="px-5 py-3">{t('mail.invitation.expires')}</th>
                <th className="px-5 py-3">{t('mail.invitation.interview')}</th>
                <th className="px-5 py-3 text-right">{t('mail.invitation.action')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {candidates.map((candidate) => {
                const rawStatus = candidate.invite_status ?? (candidate.invite_token ? candidate.status : 'not_created');
                const status = rawStatus.toLowerCase();
                const busy = generateInvite.isPending && generateInvite.variables?.candidateId === candidate.candidate_id;
                const revoking = revokeInvite.isPending && revokeInvite.variables === candidate.invite_token;
                const canRevoke = Boolean(candidate.invite_token) && ['pending', 'in_progress'].includes(status);
                const needsNewLink = !candidate.invite_token || ['expired', 'revoked'].includes(status);
                const isSendLoading = loadingId === candidate.invite_id;

                const isHighlighted = highlightId === candidate.candidate_id;

                return (
                  <tr
                    key={candidate.key}
                    ref={isHighlighted ? highlightedRowRef : undefined}
                    className={`transition-colors ${
                      isHighlighted
                        ? 'bg-accent/10 border-l-4 border-l-accent'
                        : 'hover:bg-surface-raised/70'
                    }`}
                  >
                    <td className="px-5 py-4">
                      <div className="font-medium text-foreground">{candidate.full_name}</div>
                      <div className="text-[12px] text-muted">{candidate.email}</div>
                    </td>
                    <td className="px-5 py-4 text-muted">{candidate.campaign_title || campaignById.get(candidate.campaign_id) || '-'}</td>
                    <td className="px-5 py-4"><Badge variant={inviteVariant(status)} className="capitalize">{formatStatus(status)}</Badge></td>
                    <td className="px-5 py-4 text-muted">{candidate.invite_expires_at ? new Date(candidate.invite_expires_at).toLocaleString() : '-'}</td>
                    <td className="px-5 py-4 text-muted">
                      {candidate.session_id ? (
                        <Link className="text-accent hover:underline" href={`/jobs/${candidate.campaign_id}/candidates/${candidate.candidate_id}/review`}>
                          {t('mail.invitation.reviewSession')}
                        </Link>
                      ) : t('mail.invitation.notStarted')}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="flex justify-end gap-2">
                        {candidate.invite_token && status !== 'revoked' && (
                          <Link className="inline-flex items-center gap-1 text-accent hover:underline" href={`/i/${candidate.invite_token}`} target="_blank" rel="noreferrer">
                            {t('mail.invitation.openLink')} <ArrowSquareOut size={14} />
                          </Link>
                        )}
                        {candidate.invite_id && !needsNewLink && (
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={isSendLoading}
                            disabled={isSendLoading || loadingId !== null}
                            onClick={() => void handleSendFlow(candidate.invite_id!, candidate.campaign_id)}
                          >
                            {t('mail.invitation.send')}
                          </Button>
                        )}
                        {candidate.invite_token && (
                          <Link className="inline-flex items-center gap-1 text-muted hover:text-accent" href={`/mail?candidate=${encodeURIComponent(candidate.email)}`}>
                            Mail <EnvelopeSimple size={15} />
                          </Link>
                        )}
                        {canRevoke && (
                          <Button size="sm" variant="ghost" loading={revoking} disabled={revokeInvite.isPending} onClick={() => void handleRevoke(candidate.invite_token!)} title={t('mail.invitation.revokeConfirm')}>
                            <Prohibit size={15} />
                          </Button>
                        )}
                        {needsNewLink && (
                          <Button size="sm" variant="secondary" loading={busy} disabled={busy} onClick={() => void handleGenerate(candidate)}>
                            {candidate.invite_token ? t('mail.invitation.createNewLink') : t('mail.invitation.createLink')}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
