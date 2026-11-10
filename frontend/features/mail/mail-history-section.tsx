'use client';

import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ArrowClockwise, EnvelopeSimple } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { MailPreview } from '@/components/mail-preview';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { RowActionCell } from '@/components/row-action-cell';
import { ListToolbar } from '@/components/hr/list-toolbar';
import { ServerTable } from '@/components/hr/server-table';
import { MailStatusBadge } from '@/components/hr/mail-status-badge';
import { errorMessageKey, FilteredEmpty, ListError } from '@/components/hr/list-state';
import type { HrMailRow } from '@/features/hr-views/types';
import { FILTER_KEYS, hasActiveFilters, MAIL_STATUS_FILTERS } from '@/lib/hr-list-params';
import { useMailHistory } from './use-mail-history';

const RESENDABLE = new Set(['FAILED', 'BOUNCED']);

/** Delivery history tab of /mail: server pages, campaign/status/search on the URL. */
export function MailHistorySection() {
  const { t, locale } = useI18n();
  const { state, set, query, preview, openPreview, closePreview, resend, resendingId } = useMailHistory();

  const columns = useMemo<ColumnDef<HrMailRow, unknown>[]>(() => {
    async function onResend(row: HrMailRow) {
      try {
        await resend(row);
      } catch (error) {
        showToast(t(errorMessageKey(error, 'hrViews.err.sendFailed')), 'error');
      }
    }
    return [
      {
        id: 'candidate',
        header: t('mail.delivery.candidate'),
        cell: ({ row }) => (
          <button
            type="button"
            className="block max-w-[16rem] truncate text-left text-[13px] font-medium text-foreground hover:underline"
            title={row.original.recipient}
            onClick={() => openPreview(row.original.id)}
          >
            {row.original.candidate_name ?? row.original.recipient}
          </button>
        ),
      },
      {
        id: 'campaign',
        header: t('mail.delivery.campaign'),
        cell: ({ row }) => (
          <span className="block max-w-[14rem] truncate text-[13px] text-muted" title={row.original.campaign_title ?? ''}>
            {row.original.campaign_title ?? '—'}
          </span>
        ),
      },
      { id: 'status', header: t('mail.delivery.status'), cell: ({ row }) => <MailStatusBadge status={row.original.status} /> },
      {
        id: 'sentAt',
        header: t('mail.delivery.sentAt'),
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-[12px] text-muted">
            {new Date(row.original.sent_at ?? row.original.queued_at).toLocaleString(locale)}
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('common.actions')}</span>,
        cell: ({ row }) => (
          <RowActionCell
            ariaLabel={t('common.moreActions')}
            primary={RESENDABLE.has(row.original.status) ? (
              <Button
                size="xs"
                variant="secondary"
                loading={resendingId === row.original.id}
                disabled={resendingId !== null}
                onClick={() => void onResend(row.original)}
              >
                <ArrowClockwise size={14} /> {t('mail.delivery.resend')}
              </Button>
            ) : null}
            menu={[{ label: t('mail.delivery.preview'), onSelect: () => openPreview(row.original.id) }]}
          />
        ),
      },
    ];
  }, [t, locale, openPreview, resend, resendingId]);

  const detail = preview?.data;
  const filtered = hasActiveFilters(state) || Boolean(state.campaign);
  const clearFilters = () => set({ campaign: null, ...Object.fromEntries(FILTER_KEYS.map((key) => [key, null])) });

  return (
    <div className="space-y-4">
      <ListToolbar state={state} set={set} searchPlaceholder={t('mail.search')}>
        <select
          value={state.status}
          onChange={(e) => set({ status: e.target.value })}
          aria-label={t('mail.delivery.status')}
          className="field-control w-48"
        >
          <option value="">{t('hrViews.mail.anyStatus')}</option>
          {MAIL_STATUS_FILTERS.map((status) => (
            <option key={status} value={status}>{t(`hrViews.mail.status.${status}`)}</option>
          ))}
        </select>
      </ListToolbar>

      <ServerTable
        query={query}
        columns={columns}
        page={state.page}
        pageSize={state.pageSize}
        onPageChange={(page) => set({ page }, { resetPage: false })}
        onPageSizeChange={(pageSize) => set({ pageSize })}
        emptyMessage={t('mail.noMail')}
        empty={filtered ? (
          <FilteredEmpty
            title={state.status === 'problem' ? t('hrViews.mail.noProblem') : t('hrViews.mail.noMatch')}
            onClear={clearFilters}
          />
        ) : (
          <EmptyState icon={<EnvelopeSimple size={28} />} title={t('mail.noMail')} />
        )}
      />

      <RightDrawer open={Boolean(preview)} onOpenChange={(open) => { if (!open) closePreview(); }}>
        <RightDrawerContent title={detail?.subject ?? ''} description={detail?.recipient ?? ''}>
          {detail ? (
            <MailPreview subject={detail.subject} body={detail.body} recipient={detail.recipient} renderedHtml={detail.html_body} />
          ) : preview?.isError ? (
            <div className="py-6"><ListError error={preview.error} onRetry={() => void preview.refetch()} /></div>
          ) : (
            <p className="py-8 text-center text-[13px] text-muted">{t('mail.delivery.loading')}</p>
          )}
        </RightDrawerContent>
      </RightDrawer>
    </div>
  );
}
