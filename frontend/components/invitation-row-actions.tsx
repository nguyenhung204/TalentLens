'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { showToast } from '@/components/toast-stack';
import { confirmModal } from '@/components/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { errorMessageKey } from '@/components/hr/list-state';
import { RowActionCell } from '@/components/row-action-cell';
import type { RowAction } from '@/components/row-actions-menu';
import { sendInvitationEmail } from '@/features/candidates/api';
import { getCampaignMailSnapshot } from '@/features/mail/api';
import { hrKeys } from '@/features/hr-views/queries';
import type { HrCandidateRow } from '@/features/hr-views/types';
import {
  invitationRowActions,
  mailHistoryHref,
  type InvitationMenuItem,
  type InvitationPrimary,
} from '@/features/invitations/row-actions';
import { useGenerateInviteMutation, useRevokeInviteMutation } from '@/hooks/queries/use-candidates';

const PRIMARY_LABEL: Record<InvitationPrimary, string> = {
  create_send: 'mail.invitation.createAndSend',
  create_new_send: 'mail.invitation.createNewAndSend',
  send: 'mail.invitation.send',
  resend: 'mail.delivery.resend',
  view_report: 'interviews.viewReport',
};

const MENU_LABEL: Record<InvitationMenuItem, string> = {
  open_link: 'mail.invitation.openLink',
  copy_link: 'candidates.copyInviteLink',
  view_mail: 'hrViews.invites.viewMail',
  revoke: 'hrViews.invites.revoke',
};

const BADGE_LABEL = {
  not_published: 'hrViews.invites.badge.notPublished',
  closed: 'hrViews.invites.badge.closed',
  in_progress: 'hrViews.invites.badge.inProgress',
} as const;

/** Actions column of the invitations table: one primary button (or a reason badge) + ⋯. */
export function InvitationRowActions({ row, origin }: { row: HrCandidateRow; origin: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { currentOrgId } = useOrgStore();
  const generateInvite = useGenerateInviteMutation(currentOrgId);
  const revokeInvite = useRevokeInviteMutation(currentOrgId);
  const [sending, setSending] = useState(false);
  const plan = invitationRowActions(row, new Date());
  const inviteUrl = row.invite_token && origin ? `${origin}/i/${row.invite_token}` : null;

  /** Campaign has a mail template → queue it now; otherwise set one up first. */
  async function sendFlow(inviteId: string, justCreated = false) {
    setSending(true);
    try {
      const campaignMail = await getCampaignMailSnapshot(row.campaign_id);
      if (!campaignMail) {
        if (justCreated) showToast(t('mail.invitation.linkCreatedPickTemplate'), 'info');
        router.push(`/mail/new?campaignId=${encodeURIComponent(row.campaign_id)}`);
        return;
      }
      await sendInvitationEmail(inviteId, {
        subject: campaignMail.content_snapshot.subject,
        body: campaignMail.content_snapshot.body,
      });
      showToast(t('mail.invitation.mailSent'), 'success');
    } catch (error) {
      showToast(t(errorMessageKey(error, 'mail.invitation.failedQueue')), 'error');
    } finally {
      setSending(false);
      void queryClient.invalidateQueries({ queryKey: hrKeys.all });
    }
  }

  async function createAndSend() {
    try {
      const invite = await generateInvite.mutateAsync({
        campaignId: row.campaign_id,
        candidateId: row.candidate_id,
        expiresAt: row.campaign_expires_at,
      });
      await sendFlow(invite.inviteId, true);
    } catch (error) {
      showToast(t(errorMessageKey(error, 'mail.invitation.failedCreate')), 'error');
    }
  }

  /** The mail already went out: re-sending reaches the candidate again, so ask first. */
  async function resend(inviteId: string) {
    const ok = await confirmModal({
      title: t('hrViews.invites.resendConfirm', { name: row.full_name || row.email }),
      description: t('hrViews.invites.resendHint'),
      confirmText: t('mail.delivery.resend'),
      cancelText: t('common.cancel'),
    });
    if (ok) await sendFlow(inviteId);
  }

  async function revoke() {
    if (!row.invite_token) return;
    const ok = await confirmModal({
      title: t('mail.invitation.revokeConfirm'),
      description: t('mail.invitation.revokeHint'),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await revokeInvite.mutateAsync(row.invite_token);
      showToast(t('mail.invitation.revoked'), 'success');
    } catch (error) {
      showToast(t(errorMessageKey(error, 'mail.invitation.failedRevoke')), 'error');
    }
  }

  function runMenu(item: InvitationMenuItem) {
    if (item === 'open_link' && inviteUrl) window.open(inviteUrl, '_blank', 'noopener');
    if (item === 'copy_link' && inviteUrl) {
      Promise.resolve()
        .then(() => navigator.clipboard.writeText(inviteUrl))
        .then(
          () => showToast(t('candidates.linkCopied'), 'success'),
          () => showToast(t('hrViews.invites.copyFailed'), 'error'),
        );
    }
    if (item === 'view_mail') router.push(mailHistoryHref(row));
    if (item === 'revoke') void revoke();
  }

  const menu: RowAction[] = plan.menu.map((item) => ({
    label: t(MENU_LABEL[item]),
    destructive: item === 'revoke',
    disabled: (item === 'open_link' || item === 'copy_link') && !inviteUrl,
    onSelect: () => runMenu(item),
  }));

  const busy = sending || generateInvite.isPending;
  let primary: React.ReactNode = null;
  if (plan.primary === 'view_report' && row.session_id) {
    primary = (
      <Button asChild size="sm" variant="secondary">
        <Link href={`/reports/${row.session_id}`}>{t(PRIMARY_LABEL.view_report)}</Link>
      </Button>
    );
  } else if (plan.primary && plan.primary !== 'view_report') {
    const action = plan.primary;
    const isCreate = action === 'create_send' || action === 'create_new_send';
    primary = (
      <Button
        size="sm"
        variant="secondary"
        loading={busy}
        disabled={busy || (!isCreate && !row.invite_id)}
        onClick={() => void (isCreate
          ? createAndSend()
          : action === 'resend' ? resend(row.invite_id as string) : sendFlow(row.invite_id as string))}
      >
        {t(PRIMARY_LABEL[action])}
      </Button>
    );
  } else if (plan.badge) {
    primary = <Badge variant={plan.badge === 'in_progress' ? 'accent' : 'neutral'}>{t(BADGE_LABEL[plan.badge])}</Badge>;
  }

  return <RowActionCell primary={primary} menu={menu} ariaLabel={t('common.moreActions')} />;
}
