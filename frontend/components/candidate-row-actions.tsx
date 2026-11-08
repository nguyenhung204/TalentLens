'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { ArrowRight } from '@phosphor-icons/react';
import { useDeleteCandidateCvMutation,
  useGenerateInviteMutation,
  useRemoveCandidateMutation,
  useUploadCandidateCvMutation,
} from '@/hooks/queries/use-candidates';
import type { HrCandidateRow } from '@/features/hr-views/types';

interface CandidateRowActionsProps {
  candidate: HrCandidateRow;
  origin: string;
}

const inviteUrlFor = (origin: string, token: string | null) => (token && origin ? `${origin}/i/${token}` : null);

const invitationsHref = (c: HrCandidateRow) =>
  `/invitations?${new URLSearchParams({ campaign: c.campaign_id, q: c.email, highlight: c.candidate_id })}`;

const campaignHasExpired = (expiresAt: string | null) => Boolean(expiresAt && new Date(expiresAt).getTime() <= Date.now());

/**
 * Consolidated action menu for a candidate row.
 * Keeps the row surface clean by tucking secondary actions into a kebab menu.
 */
export function CandidateRowActions({ candidate, origin }: CandidateRowActionsProps) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const generateInvite = useGenerateInviteMutation(currentOrgId);
  const uploadCv = useUploadCandidateCvMutation(currentOrgId);
  const deleteCv = useDeleteCandidateCvMutation(currentOrgId);
  const removeCandidate = useRemoveCandidateMutation(currentOrgId);
  const [copying, setCopying] = useState(false);

  const url = inviteUrlFor(origin, candidate.invite_token);

  async function handleGenerateInvite() {
    try {
      const result = await generateInvite.mutateAsync({
        campaignId: candidate.campaign_id,
        candidateId: candidate.candidate_id,
        expiresAt: candidate.campaign_expires_at,
      });
      showToast(
        <div className="flex flex-col gap-2">
          <span>{t('candidates.inviteCreatedNotSent')}</span>
          <Link
            href={invitationsHref(candidate)}
            className="inline-flex w-fit items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-[12px] font-medium text-background transition-colors hover:bg-foreground/90"
          >
            {t('campaigns.nextStepInvitations')} <ArrowRight size={12} weight="bold" />
          </Link>
        </div>,
        'success',
        8000
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('mail.invitation.failedCreate'), 'error');
    }
  }

  async function handleUploadCv(file: File) {
    try {
      await uploadCv.mutateAsync({
        campaignId: candidate.campaign_id,
        candidateId: candidate.candidate_id,
        file,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.actionFailed'), 'error');
    }
  }

  async function handleDeleteCv() {
    const ok = await confirmModal({
      title: `${t('common.delete')} ${candidate.cv_filename ?? 'CV'}`,
      description: t('common.deletePrompt'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await deleteCv.mutateAsync(candidate);
      showToast(t('common.saved'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.actionFailed'), 'error');
    }
  }

  async function handleRemove() {
    const ok = await confirmModal({
      title: t('campaigns.removeCandidateConfirm'),
      description: t('campaigns.removeCandidateHint'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await removeCandidate.mutateAsync(candidate);
      showToast(t('common.saved'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.actionFailed'), 'error');
    }
  }

  function copyInviteLink() {
    if (!url) return;
    void navigator.clipboard.writeText(url).then(() => {
      setCopying(true);
      setTimeout(() => setCopying(false), 1500);
    });
  }

  const canGenerateInvite =
    !url &&
    candidate.campaign_status === 'published' &&
    !campaignHasExpired(candidate.campaign_expires_at);

  // Campaign chưa xuất bản: hiện nút tắt + lý do thay vì ẩn hành động.
  const needsPublish =
    !url &&
    candidate.campaign_status === 'draft' &&
    !campaignHasExpired(candidate.campaign_expires_at);

  const actions: Parameters<typeof RowActionsMenu>[0]['actions'] = [];

  if (candidate.cv_document_id) {
    actions.push(
      {
        label: t('candidates.viewCv'),
        onSelect: () => window.open(`/cv/${candidate.cv_document_id}/analysis`, '_blank'),
      },
      {
        label: t('candidates.deleteCv'),
        destructive: true,
        onSelect: () => void handleDeleteCv(),
      },
    );
  } else {
    actions.push({
      label: t('candidates.uploadCv'),
      onSelect: () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/pdf,.pdf';
        input.onchange = (e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          if (file) void handleUploadCv(file);
        };
        input.click();
      },
    });
  }

  if (url) {
    actions.push({
      label: copying ? t('candidates.linkCopied') : t('candidates.copyInviteLink'),
      onSelect: copyInviteLink,
    });
  }

  if (canGenerateInvite) {
    actions.push({
      label: t('campaigns.generateInvite'),
      onSelect: () => void handleGenerateInvite(),
    });
  }

  if (needsPublish) {
    actions.push({
      label: `${t('campaigns.generateInvite')} · ${t('campaigns.publishFirst')}`,
      disabled: true,
      onSelect: () => undefined,
    });
  }

  actions.push({
    label: t('campaigns.removeCandidate'),
    destructive: true,
    disabled: candidate.status === 'in_progress' || candidate.invite_status === 'IN_PROGRESS',
    onSelect: () => void handleRemove(),
  });

  return (
    <div className="flex items-center justify-end gap-2">
      {candidate.session_id && candidate.status === 'completed' ? (
        <Button asChild size="sm" variant="secondary">
          <Link
            href={`/reports/${candidate.session_id}`}
            onClick={(e) => e.stopPropagation()}
          >
            {t('review.title')}
          </Link>
        </Button>
      ) : canGenerateInvite ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={generateInvite.isPending}
          loading={generateInvite.isPending}
          onClick={(e) => {
            e.stopPropagation();
            void handleGenerateInvite();
          }}
        >
          {t('campaigns.generateInvite')}
        </Button>
      ) : needsPublish ? (
        <span title={t('campaigns.publishFirst')} className="inline-flex">
          <Button size="sm" variant="secondary" disabled aria-label={`${t('campaigns.generateInvite')}. ${t('campaigns.publishFirst')}`}>
            {t('campaigns.generateInvite')}
          </Button>
        </span>
      ) : null}
      <RowActionsMenu actions={actions} ariaLabel={t('common.moreActions')} />
    </div>
  );
}
