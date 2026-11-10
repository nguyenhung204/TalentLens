'use client';

import { useMemo, useSyncExternalStore } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { EnvelopeSimple } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useHrCandidatesQuery } from '@/features/hr-views/queries';
import type { HrCandidateRow, InviteFilter } from '@/features/hr-views/types';
import { ListToolbar } from '@/components/hr/list-toolbar';
import { FilterChip } from '@/components/hr/filter-chip';
import { ServerTable } from '@/components/hr/server-table';
import { CampaignGroupList } from '@/components/hr/campaign-group-list';
import { ListEmpty } from '@/components/hr/list-state';
import { EmptyState } from '@/components/ui/empty-state';
import { InviteStateBadge } from '@/components/hr/invite-state-badge';
import { MailStatusBadge } from '@/components/hr/mail-status-badge';
import { InvitationRowActions } from '@/components/invitation-row-actions';
import { CampaignLinkCell, CandidateCell } from '@/features/candidates/candidate-columns';
import { CANDIDATE_SORTS, GROUP_PAGE_SIZE, groupRowsQuery, hasActiveFilters, type ListUrlState } from '@/lib/hr-list-params';
import { useInvitationsList } from './use-invitations-list';

const INVITE_CHIPS: InviteFilter[] = ['none', 'pending', 'expiring', 'in_progress', 'completed', 'expired', 'revoked'];

/** Whole row of the candidate the page was opened for (`?highlight=`). */
const HIGHLIGHT_ROW = '[&>td]:bg-accent/10 [&>td:first-child]:shadow-[inset_4px_0_0_var(--color-accent)]';
const highlightRow = (highlight: string | null) => (row: HrCandidateRow) =>
  highlight && row.candidate_id === highlight ? HIGHLIGHT_ROW : undefined;

const noSubscribe = () => () => undefined;

function useInvitationColumns({ withCampaign = true } = {}) {
  const { t, locale } = useI18n();
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
  return useMemo<ColumnDef<HrCandidateRow, unknown>[]>(() => {
    const columns: ColumnDef<HrCandidateRow, unknown>[] = [
      {
        id: 'candidate',
        header: t('mail.invitation.candidate'),
        cell: ({ row }) => (
          <div
            id={`invite-row-${row.original.candidate_id}`}
          >
            <CandidateCell row={{ ...row.original, phone: null }} />
          </div>
        ),
      },
      {
        id: 'campaign',
        header: t('mail.invitation.job'),
        cell: ({ row }) => <CampaignLinkCell id={row.original.campaign_id} title={row.original.campaign_title} />,
      },
      { id: 'invite', header: t('mail.invitation.linkStatus'), cell: ({ row }) => <InviteStateBadge state={row.original.invite_state} /> },
      {
        id: 'expires',
        header: t('mail.invitation.expires'),
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-[12px] text-muted">
            {row.original.invite_expires_at ? new Date(row.original.invite_expires_at).toLocaleString(locale) : '-'}
          </span>
        ),
      },
      {
        id: 'mail',
        header: t('hrViews.invites.colMail'),
        cell: ({ row }) => row.original.last_mail_status
          ? <MailStatusBadge status={row.original.last_mail_status} />
          : <span className="text-[12px] text-muted">{t('hrViews.invites.noMail')}</span>,
      },
      {
        id: 'interview',
        header: t('mail.invitation.interview'),
        cell: ({ row }) => row.original.session_id ? (
          <Link
            className="text-[13px] text-accent hover:underline"
            href={`/jobs/${row.original.campaign_id}/candidates/${row.original.candidate_id}/review`}
          >
            {t('mail.invitation.reviewSession')}
          </Link>
        ) : <span className="text-[12px] text-muted">{t('mail.invitation.notStarted')}</span>,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('mail.invitation.action')}</span>,
        cell: ({ row }) => <InvitationRowActions row={row.original} origin={origin} />,
      },
    ];
    return withCampaign ? columns : columns.filter((c) => c.id !== 'campaign');
  }, [t, locale, origin, withCampaign]);
}

function InvitationsGroupTable({ state, campaignId, page, onPageChange, highlight }: {
  state: ListUrlState;
  campaignId: string;
  page: number;
  onPageChange: (page: number) => void;
  highlight: string | null;
}) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const query = useHrCandidatesQuery(currentOrgId, groupRowsQuery('candidates', state, campaignId, page));
  const columns = useInvitationColumns({ withCampaign: false });
  return (
    <ServerTable
      query={query}
      columns={columns}
      page={page}
      pageSize={GROUP_PAGE_SIZE}
      onPageChange={onPageChange}
      emptyMessage={t('hrViews.list.noMatch')}
      rowClassName={highlightRow(highlight)}
    />
  );
}

/** First run: no candidate to invite yet (the page header already links to "Thêm ứng viên"). */
function InvitationsEmpty() {
  const { t } = useI18n();
  return (
    <EmptyState
      icon={<EnvelopeSimple size={28} />}
      title={t('mail.invitation.emptyTitle')}
      description={t('mail.invitation.emptyDescription')}
    />
  );
}

/** Invitations: invite-state chips, server pages, grouped by campaign by default. */
export function InvitationsListSection({ highlight }: { highlight: string | null }) {
  const { t } = useI18n();
  const { state, set, query, clearFilters, expiringCount } = useInvitationsList(highlight);
  const columns = useInvitationColumns();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('hrViews.list.colInvite')}>
        <FilterChip active={!state.invite} onClick={() => set({ invite: null, mailed: null })}>
          {t('hrViews.list.chip.all')}
        </FilterChip>
        {INVITE_CHIPS.map((invite) => (
          <FilterChip
            key={invite}
            active={state.invite === invite}
            onClick={() => set({ invite: state.invite === invite ? null : invite, mailed: null })}
          >
            {invite === 'expiring'
              ? (expiringCount === undefined
                ? t('hrViews.invites.chip.expiring')
                : t('hrViews.invites.chip.expiringCount', { count: expiringCount }))
              : t(`hrViews.list.invite.${invite}`)}
          </FilterChip>
        ))}
      </div>

      <ListToolbar state={state} set={set} sorts={CANDIDATE_SORTS} groupable />

      {state.view === 'group' ? (
        <CampaignGroupList
          scope="candidates"
          state={state}
          set={set}
          onClearFilters={clearFilters}
          empty={<InvitationsEmpty />}
          renderTable={(campaignId, page, onPageChange) => (
            <InvitationsGroupTable
              state={state}
              campaignId={campaignId}
              page={page}
              onPageChange={onPageChange}
              highlight={highlight}
            />
          )}
        />
      ) : (
        <ServerTable
          query={query}
          columns={columns}
          page={state.page}
          pageSize={state.pageSize}
          onPageChange={(page) => set({ page }, { resetPage: false })}
          onPageSizeChange={(pageSize) => set({ pageSize })}
          emptyMessage={t('hrViews.list.noMatch')}
          rowClassName={highlightRow(highlight)}
          empty={<ListEmpty filtered={hasActiveFilters(state)} onClear={clearFilters} empty={<InvitationsEmpty />} />}
        />
      )}
    </div>
  );
}
