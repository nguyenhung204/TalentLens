'use client';

import { useState } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { useHrCandidatesQuery } from '@/features/hr-views/queries';
import type { HrCandidateRow } from '@/features/hr-views/types';
import { BULK_MAX_RECIPIENTS, type BulkRecipient, type BulkScope } from './types';

export const PICKER_PAGE_SIZE = 10;

interface ManualPickerProps {
  orgId: string | null | undefined;
  campaignId: string;
  scope: BulkScope;
  q: string;
  selected: Map<string, BulkRecipient>;
  onToggle: (recipient: BulkRecipient) => void;
}

function toRecipient(row: HrCandidateRow): BulkRecipient | null {
  if (!row.invite_id) return null;
  return { invite_id: row.invite_id, candidate_id: row.candidate_id, full_name: row.full_name, email: row.email };
}

/**
 * Hand-picked recipients: one server page of sendable invites at a time
 * (`/hr/candidates?invite=sendable&mailed=<scope>`). The selection lives in
 * the parent, so it survives paging. The parent keys this component by its
 * filter, which brings the pager back to page 1.
 */
export function ManualPicker({ orgId, campaignId, scope, q, selected, onToggle }: ManualPickerProps) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const query = useHrCandidatesQuery(orgId, {
    campaign_id: campaignId,
    invite: 'sendable',
    mailed: scope,
    q,
    page,
    pageSize: PICKER_PAGE_SIZE,
  });
  const rows = (query.data?.items ?? []).map(toRecipient).filter((r): r is BulkRecipient => r !== null);
  const totalPages = query.data?.totalPages ?? 0;
  const full = selected.size >= BULK_MAX_RECIPIENTS;

  if (query.isError) {
    return (
      <div className="rounded-lg border border-border bg-surface p-4 text-center text-[13px] text-muted">
        <p>{t('hrViews.bulk.loadError')}</p>
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => void query.refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {query.isPending ? (
        <p className="py-6 text-center text-[13px] text-muted">{t('mailBulk.loading')}</p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface p-6 text-center text-[13px] text-muted">
          {t('mailBulk.noMatch')}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {rows.map((row) => {
            const checked = selected.has(row.invite_id);
            return (
              <li key={row.invite_id}>
                <label className="flex cursor-pointer items-center gap-3 p-3 text-[13px] hover:bg-surface-raised">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && full}
                    onChange={() => onToggle(row)}
                    className="h-4 w-4 rounded border-border text-accent focus:ring-accent"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-foreground" title={row.full_name}>{row.full_name}</span>
                    <span className="block truncate text-[11px] text-muted" title={row.email}>{row.email}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex items-center justify-between text-[12px] text-muted">
        <span>{t('mailBulk.selected', { count: selected.size })}</span>
        {totalPages > 1 && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label={t('hrViews.bulk.prevPage')}>
              <CaretLeft size={14} />
            </Button>
            <span>{t('hrViews.bulk.pageOf', { page, total: totalPages })}</span>
            <Button size="sm" variant="ghost" disabled={page >= totalPages} onClick={() => setPage(page + 1)} aria-label={t('hrViews.bulk.nextPage')}>
              <CaretRight size={14} />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
